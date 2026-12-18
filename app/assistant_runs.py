"""Mailbox-scoped, bounded live streams. The conversation DB owns final answers."""
import asyncio
import json
import logging
import queue
import threading
import time
from contextlib import nullcontext
from contextvars import copy_context

from fastapi import HTTPException
from fastapi.responses import StreamingResponse

from . import account_context, config

_lock = threading.RLock()
_runs = {}


def _owner():
    return (str(config.DB_PATH), (account_context.current.get() or {}).get('ACCOUNT_ID', ''))


def _prune():
    cutoff = time.monotonic() - 3600
    finished = sorted((run.ended, key) for key, run in _runs.items() if run.ended)
    for i, (ended, key) in enumerate(finished):
        if ended < cutoff or i < len(finished)-100:
            del _runs[key]


class Run:
    def __init__(self, payload):
        self.key = payload.run_id
        self.cid = payload.conversation_id
        self.title = payload.question[:72]
        self.state = 'running'
        self.stage = ''
        self.progress = None
        self.review = False
        self.message_id = None
        self.ended = 0
        self.stop = threading.Event()
        self.output = queue.SimpleQueue()
        self.gate = threading.Event()
        self.gate.set()
        self.editable = False
        self.plan = []
        self.amendment = ''
        self.size = len(payload.question)
        self.expires = 0

    def checkpoint(self):
        while not self.stop.is_set():
            if self.gate.wait(1):
                return not self.stop.is_set()
            if time.monotonic() >= self.expires:
                self.stop.set()
            else:
                with _lock:
                    if self.output is not None:
                        self.output.put('{"type":"holding"}\n')
        return False

    def changes(self):
        with _lock:
            text = self.amendment
            if text:
                self.amendment = ''
                self.plan = []
                self.review = False
                self.progress = None
            return text

    def seal(self):
        while self.checkpoint():
            with _lock:
                if self.amendment or self.stop.is_set():
                    return False
                if self.gate.is_set():
                    self.editable = False
                    return True
        return False

    def status(self):
        return dict(key=self.key, conversation=self.cid, title=self.title, state=self.state,
                    stage=self.stage, progress=self.progress, message_id=self.message_id,
                    held=not self.gate.is_set() and self.state=='running', editable=self.editable,
                    plan=[dict(i) for i in self.plan])

    def emit(self, line):
        with _lock:
            if self.stop.is_set():
                return False
            for chunk in line.splitlines():
                if not chunk.strip():
                    continue
                event = json.loads(chunk)
                kind = event.get('type')
                if kind == 'amended':
                    self.title = event['question'][:72]
                elif kind == 'meta':
                    self.cid = event['conversation_id']
                elif kind == 'plan':
                    self.plan = event['plan']
                elif kind == 'status':
                    self.stage = event.get('message', '')
                    self.progress = event.get('progress')
                elif kind == 'tool_step':
                    self.stage = event['step'].get('title', '')
                elif kind == 'action' or (kind == 'artifact' and (
                        event['artifact'].get('proposal_id') or event['artifact'].get('kind') in ('script_approval','ui_preference'))):
                    self.review = True
                elif kind == 'done':
                    self.message_id = event.get('message_id')
                    self.state = 'review' if self.review else 'done'
                elif kind == 'error':
                    self.state = 'failed'
            if self.output is not None:
                self.output.put(line)
        return True

    async def consume_async(self, source):
        async for line in source:
            if not self.emit(line):
                break

    def produce(self, source):
        scope = account_context.current.get()
        try:
            with account_context.use(scope) if scope else nullcontext():
                if hasattr(source, '__aiter__'):
                    asyncio.run(self.consume_async(source))
                else:
                    for line in source:
                        if not self.emit(line):
                            break
        except Exception:
            logging.getLogger(__name__).exception('Assistant stream interrupted')
            self.emit(json.dumps(dict(type='error', message='回答中断，请重新核对。'))+'\n')
        finally:
            with _lock:
                self.editable = False
                if self.state == 'running':
                    self.state = 'stopped' if self.stop.is_set() else 'failed'
                self.ended = time.monotonic()
                if self.output is not None:
                    self.output.put(None)
                self.output = None

    def response(self, source):
        output = self.output
        async def read():
            try:
                while True:
                    try:
                        line = output.get_nowait()
                    except queue.Empty:
                        await asyncio.sleep(.04)
                        continue
                    if line is None:
                        return
                    yield line
            finally:
                with _lock:
                    self.output = None
        threading.Thread(target=copy_context().run, args=(self.produce,source),daemon=True).start()
        return StreamingResponse(read(), media_type='application/x-ndjson')


def dispatch(payload, prepare):
    if not payload.run_id:
        return prepare(payload, None)
    owner = _owner()
    key = (owner, payload.run_id)
    with _lock:
        _prune()
        active = [run for (who,_),run in _runs.items() if who==owner and run.state=='running']
        if key in _runs or any(payload.conversation_id and r.cid==payload.conversation_id for r in active):
            raise HTTPException(409, '当前对话仍在处理，请稍后继续。')
        if len(active) >= 6:
            raise HTTPException(429, '正在处理的对话较多，请稍后继续。')
        run = _runs[key] = Run(payload)
    try:
        return prepare(payload, run)
    except Exception:
        with _lock:
            _runs.pop(key, None)
        raise


def listing():
    owner = _owner()
    with _lock:
        _prune()
        return [r.status() for (who,_),r in _runs.items() if who==owner]


def stop(key):
    with _lock:
        run = _runs.get((_owner(),key))
        if not run:
            raise HTTPException(404, '任务不存在')
        if run.state=='running':
            run.stop.set()
            run.gate.set()
        return run.status()


def active(cid):
    return any(r['conversation']==cid and r['state']=='running' for r in listing())


def forget(cid):
    owner = _owner()
    with _lock:
        for key, run in list(_runs.items()):
            if key[0] == owner and run.cid == cid and run.state != 'running':
                del _runs[key]


def control(key, command):
    with _lock:
        run = _runs.get((_owner(), key))
        if not run or run.state != 'running' or not run.editable or run.stop.is_set():
            raise HTTPException(409, '当前对话仍在处理，请稍后继续。')
        op = command.get('op')
        if op == 'pause':
            run.expires = time.monotonic() + 1800
            run.gate.clear()
        elif op == 'resume':
            run.gate.set()
        elif op == 'amend':
            text = command.get('text')
            if not isinstance(text,str) or not text.strip() or run.size+len(text)+8>12000 or run.amendment:
                raise HTTPException(400, '补充要求过长或为空。')
            run.amendment = text.strip()
            run.size += len(text)+8
            run.gate.set()
        elif op == 'order' and not run.gate.is_set():
            ids = command.get('ids')
            pending = {item['id']:item for item in run.plan if item['status']=='pending'}
            if (not isinstance(ids,list) or not all(isinstance(i,str) and i in pending for i in ids)
                    or len(set(ids))!=len(ids) or command.get('before')!=list(pending)):
                raise HTTPException(409, '计划已更新，请重新查看。')
            run.plan = [i for i in run.plan if i['status']!='pending']+[pending[i] for i in ids]
        else:
            raise HTTPException(409, '计划已更新，请重新查看。')
        return run.status()
