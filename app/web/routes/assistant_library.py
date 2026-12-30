"""Local search, bookmarks and explicitly retained assistant materials."""
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Path, Query, Request, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ... import assistant_library as library

router = APIRouter(prefix='/api/assistant/library')
MAX_UPLOAD = 16 * 1024 * 1024
ItemId = Annotated[int, Path(gt=0, lt=2**63)]


class SaveTurn(BaseModel):
    kind: Literal['favorite', 'library']
    mid: int = Field(gt=0, lt=2**63)
    file_id: str = Field(default='', max_length=16)


@router.get('/search')
def search(response: Response, q: str = Query('', max_length=200),
           scope: Literal['all', 'chat', 'files', 'favorite', 'library', 'tasks'] = 'all',
           offset: int = Query(0, ge=0, lt=2**31), project: str = Query('', max_length=80)):
    response.headers['Cache-Control'] = 'no-store'
    return library.search(q, scope, offset, project=project)


@router.post('/items')
def save(payload: SaveTurn):
    try:
        return library.save_message(payload.kind, payload.mid, payload.file_id)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post('/import')
async def upload(request: Request, name: str = Query(min_length=1, max_length=240)):
    raw = bytearray()
    async for part in request.stream():
        if len(raw) + len(part) > MAX_UPLOAD:
            raise HTTPException(413, '单份资料不能超过 16 MB')
        raw.extend(part)
    try:
        return await run_in_threadpool(library.import_file, name, bytes(raw))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get('/items/{item_id}')
def read(item_id: ItemId, response: Response):
    item = library.detail(item_id)
    if not item:
        raise HTTPException(404, '记录不存在')
    response.headers['Cache-Control'] = 'no-store'
    return item


@router.get('/items/{item_id}/file')
def download(item_id: ItemId):
    try:
        name, _, data = library.download(item_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    return Response(data, media_type='application/octet-stream', headers={
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': "attachment; filename*=UTF-8''" + quote(name, safe='')})


@router.delete('/items/{item_id}')
def remove(item_id: ItemId):
    if not library.remove(item_id):
        raise HTTPException(404, '记录不存在')
    return {'ok': True}


class Project(BaseModel):
    name: str = Field(max_length=80)


@router.put('/items/{item_id}/project')
def project(item_id: ItemId, payload: Project):
    if not library.set_project(item_id, payload.name):
        raise HTTPException(404, '资料不存在')
    return {'ok': True}


@router.get('/compare')
def compare(response: Response, left: int = Query(gt=0, lt=2**63), right: int = Query(gt=0, lt=2**63)):
    response.headers['Cache-Control'] = 'no-store'
    try:
        return library.compare(left, right)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get('/preview/{source}/{key}')
def preview(source: Literal['items', 'outputs'], key: str, response: Response, page: int = Query(0, ge=0)):
    from ...agent import script_runner
    from ...attachment_preview import preview_attachment
    from ...assistant_attachments import kind, TEXT_FORMATS
    try:
        if source == 'items':
            if not key.isdecimal() or not 0 < int(key) < 2**63:
                raise ValueError('文件不存在')
            name, _, raw = library.download(int(key))
        else:
            name, _, raw = script_runner.load_output(key)
    except ValueError as exc:
        raise HTTPException(404, '文件已不可用，请在资料库中查看是否保存了副本') from exc
    response.headers['Cache-Control'] = 'no-store'
    ext = kind(name)
    if ext in {'pptx', 'odt', 'ods', 'odp'} | TEXT_FORMATS:
        from ...attachment_text import _extract_text, AttachmentReadError
        try:
            data = _extract_text(dict(name=name, payload=raw), expanded=True)
            return dict(kind='text', text=data['text'], message='' if data['note']=='本地文字提取，不执行 CSV 公式' else data['note'])
        except AttachmentReadError as exc:
            return dict(kind='unsupported',message=str(exc))
    return preview_attachment(dict(name=name, payload=raw), page)
