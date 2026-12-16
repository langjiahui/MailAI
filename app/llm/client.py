"""LLM HTTP 客户端：使用 urllib.request，兼容内网网关/自签证书等 httpx 握手失败的场景。"""
import json
import logging
import re
import socket
import time
import ssl
import urllib.error
import urllib.request
from typing import Any

import certifi

from .. import config
from .providers import completion_url, adapt_body
from . import usage
from .output import content_text, has_tool_markup, visible_text, VisibleTextStream

log = logging.getLogger(__name__)
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
MAX_STREAM_LINE_BYTES = 128 * 1024
MAX_STREAM_TEXT = 100000


def _response_chunks(resp, deadline):
    """Bound bytes and wall time, including gateways that never finish output."""
    total = 0
    while True:
        if time.monotonic() >= deadline:
            raise RuntimeError('模型响应超时，请缩小分析范围后重试')
        chunk = resp.read1(16384)
        if not chunk:
            return
        total += len(chunk)
        if total > MAX_RESPONSE_BYTES:
            raise RuntimeError('模型响应过大，请分批分析')
        yield chunk


def _response_lines(resp, deadline):
    pending = b''
    for chunk in _response_chunks(resp, deadline):
        pending += chunk
        lines = pending.split(b'\n')
        pending = lines.pop()
        for line in lines:
            if len(line) > MAX_STREAM_LINE_BYTES:
                raise RuntimeError('模型返回了过大的数据行')
            yield line
        if len(pending) > MAX_STREAM_LINE_BYTES:
            raise RuntimeError('模型返回了过大的数据行')
    if pending:
        yield pending


def _ssl_context(verify_ssl: bool | None = None) -> ssl.SSLContext:
    """构造 SSL 上下文。
    默认使用系统证书并校验；内网自签/异常网关可设 LLM_VERIFY_SSL=false。"""
    should_verify = config.LLM_VERIFY_SSL if verify_ssl is None else verify_ssl
    if should_verify:
        ctx = ssl.create_default_context()
        ctx.load_verify_locations(cafile=certifi.where())
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    else:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        ctx.minimum_version = ssl.TLSVersion.TLSv1
        ctx.options |= ssl.OP_LEGACY_SERVER_CONNECT
    return ctx


def available() -> bool:
    return bool(config.LLM_API_KEY)


class ToolCallingUnsupportedError(RuntimeError):
    """Raised when the configured model endpoint rejects OpenAI tools parameters."""


def outbound_messages(messages):
    """Mask textual fields on both streaming and non-streaming transports."""
    from ..verification_codes import mask
    from ..parser import redact

    def clean(value):
        if isinstance(value, list):
            return [clean(v) for v in value]
        if isinstance(value, dict):
            return {k: v if k in ('tool_call_id', 'id', 'image_url', 'file_data') else clean(v)
                    for k, v in value.items()}
        if isinstance(value, str):
            return redact(mask(value))
        return value
    return clean(messages)


def chat_completion(messages: list[dict[str, Any]], *, response_format: dict | None = None,
                    temperature: float = 0.1, stream: bool = False,
                    max_tokens: int | None = None, timeout: int | None = None,
                    model: str | None = None, base_url: str | None = None,
                    api_key: str | None = None, verify_ssl: bool | None = None,
                    provider: str | None = None, extra_params: dict | None = None,
                    tools: list[dict[str, Any]] | None = None,
                    tool_choice: str | dict[str, Any] | None = None,
                    raise_errors: bool = False) -> dict | None:
    """调用 OpenAI 兼容 chat completions 接口，返回解析后的 JSON 响应。"""
    effective_api_key = config.LLM_API_KEY if api_key is None else api_key
    if not effective_api_key:
        return None
    effective_base_url = config.LLM_BASE_URL if base_url is None else base_url
    url = completion_url(effective_base_url)
    body: dict[str, Any] = {"model": model or config.LLM_MODEL, "messages": outbound_messages(messages),
                            "temperature": temperature}
    if response_format:
        body["response_format"] = response_format
    if max_tokens:
        body["max_tokens"] = max_tokens
    if tools:
        body["tools"] = tools
        if tool_choice is not None:
            body["tool_choice"] = tool_choice
    body = adapt_body(body, provider or config.LLM_PROVIDER,
                      config.LLM_EXTRA_PARAMS if extra_params is None else extra_params)
    req = urllib.request.Request(
        url, data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={"Authorization": f"Bearer {effective_api_key}",
                 "Content-Type": "application/json; charset=utf-8"}, method="POST")
    usage_ctx = usage.context(provider or config.LLM_PROVIDER, url, body['model'])
    result = None
    try:
        deadline = time.monotonic() + min(timeout or config.LLM_TIMEOUT, 300)
        with urllib.request.urlopen(req, context=(_ssl_context() if verify_ssl is None else _ssl_context(verify_ssl)), timeout=min(timeout or config.LLM_TIMEOUT, 300)) as resp:
            raw = b''.join(_response_chunks(resp, deadline)).decode("utf-8")
            try:
                result = json.loads(raw)
            except json.JSONDecodeError:
                pass
    except urllib.error.HTTPError as e:
        log.warning("LLM HTTP %s", e.code)
        e.close()
        if raise_errors:
            if tools and e.code in (400, 422):
                raise ToolCallingUnsupportedError(f"模型接口不支持工具调用（HTTP {e.code}）") from None
            detail = {401: "API Key 无效", 403: "无权访问此模型", 402: "账户余额不足",
                      404: "接口地址或模型不存在", 429: "请求限流或额度不足",
                      400: "模型或请求参数不兼容"}.get(e.code, "服务商请求失败")
            raise RuntimeError(f"{detail}（HTTP {e.code}）") from None
        return None
    except (socket.timeout, urllib.error.URLError) as e:
        log.warning("LLM 连接失败: %s", e)
        if raise_errors:
            raise RuntimeError("连接失败或超时，请检查网络、API 地址和证书") from None
        return None
    except Exception as e:
        log.warning("LLM 请求异常: %s", e)
        if raise_errors:
            raise RuntimeError("模型请求失败，请检查接口与响应格式") from None
        return None
    finally:
        usage.record(usage_ctx, result if isinstance(result, dict) else None)
    try:
        result = json.loads(raw)
        if isinstance(result, dict):
            for choice in result.get('choices') or []:
                if not isinstance(choice, dict):
                    continue
                message = choice.get('message') or {}
                if isinstance(message, dict) and message.get('content') is not None:
                    if has_tool_markup(message['content']):
                        message['tool_markup'] = True
                    message['content'] = visible_text(message['content'])
        return result
    except json.JSONDecodeError:
        log.warning("LLM 返回非 JSON，响应长度 %d", len(raw))
        return None


def chat_completion_stream(messages: list[dict[str, Any]], *, temperature: float = 0.2,
                           max_tokens: int | None = None, timeout: int | None = None,
                           model: str | None = None, require_completion: bool = False,
                           base_url: str | None = None, api_key: str | None = None,
                           provider: str | None = None, verify_ssl: bool | None = None,
                           extra_params: dict | None = None):
    """逐段产出 OpenAI 兼容 SSE 响应中的文本 delta。"""
    effective_key = config.LLM_API_KEY if api_key is None else api_key
    if (api_key is None and not available()) or (api_key is not None and not effective_key):
        return
    effective_provider = provider or config.LLM_PROVIDER
    url = completion_url(config.LLM_BASE_URL if base_url is None else base_url)
    body: dict[str, Any] = {
        "model": model or config.LLM_MODEL,
        "messages": outbound_messages(messages),
        "temperature": temperature,
        "stream": True,
    }
    if max_tokens:
        body["max_tokens"] = max_tokens
    # Unknown gateways retain their existing request contract. They can opt in
    # through extra_params; absent usage is explicitly recorded as unreported.
    if effective_provider in ('deepseek', 'kimi', 'kimi_code', 'ollama'):
        body['stream_options'] = {'include_usage': True}
    body = adapt_body(body, effective_provider, config.LLM_EXTRA_PARAMS if extra_params is None else extra_params)
    usage_ctx = usage.context(effective_provider, url, body['model'])
    usage_response = None
    req = urllib.request.Request(
        url, data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={"Authorization": f"Bearer {effective_key}",
                 "Content-Type": "application/json; charset=utf-8",
                 "Accept": "text/event-stream"}, method="POST",
    )
    emitted = finished = False
    text_length = 0
    visible = VisibleTextStream()
    try:
        deadline = time.monotonic() + min(timeout or config.LLM_TIMEOUT, 300)
        with urllib.request.urlopen(req, context=(_ssl_context() if verify_ssl is None else _ssl_context(verify_ssl)), timeout=min(timeout or config.LLM_TIMEOUT, 300)) as resp:
            for raw_line in _response_lines(resp, deadline):
                line = raw_line.decode("utf-8", errors="ignore").strip()
                if not line.startswith("data:"):
                    continue
                payload = line[5:].strip()
                if payload == "[DONE]":
                    finished = True
                    break
                try:
                    event = json.loads(payload)
                    if event.get('usage'):
                        usage_response = event
                    choice = event.get("choices", [{}])[0]
                    if choice.get('finish_reason') == 'length' and require_completion:
                        raise RuntimeError('模型输出达到长度上限，分析尚未完成')
                    if choice.get('finish_reason') == 'stop':
                        finished = True
                    # 兼容标准 OpenAI SSE、部分内网网关的 message.content，及分段内容数组。
                    content = (choice.get("delta") or {}).get("content")
                    if content is None:
                        content = (choice.get("message") or {}).get("content")
                    content = content_text(content)
                    if isinstance(content, str) and content:
                        text_length += len(content)
                        if text_length > MAX_STREAM_TEXT:
                            raise RuntimeError('模型输出过长，请分批分析')
                        content = visible.feed(content)
                        if content:
                            emitted = True
                            yield content
                    # Final usage can arrive after finish_reason, with choices=[].
                except (json.JSONDecodeError, TypeError, IndexError):
                    continue
        tail = visible.finish()
        if require_completion and (emitted or tail) and not finished:
            raise RuntimeError('模型连接提前结束，分析尚未完成')
        if tail:
            yield tail
    except Exception as exc:
        log.warning("LLM 流式请求异常: %s", exc)
        if require_completion and emitted:
            raise RuntimeError('分析连接中断，请重试') from exc
        return
    finally:
        usage.record(usage_ctx, usage_response)


def chat_completion_tools_stream(
    messages: list[dict[str, Any]],
    *,
    temperature: float = 0.1,
    max_tokens: int | None = None,
    timeout: int | None = None,
    tools: list[dict[str, Any]] | None = None,
    tool_choice: str | dict[str, Any] | None = None,
):
    """Stream OpenAI-compatible chat completions with optional tools.

    Yields ('delta', text) for live text tokens as they arrive, and finally
    yields ('result', response_dict) matching chat_completion()'s shape.
    """
    if not available():
        raise RuntimeError("LLM 未配置")
    effective_provider = config.LLM_PROVIDER
    url = completion_url(config.LLM_BASE_URL)
    body: dict[str, Any] = {
        "model": config.LLM_MODEL,
        "messages": outbound_messages(messages),
        "temperature": temperature,
        "stream": True,
    }
    if max_tokens:
        body["max_tokens"] = max_tokens
    if tools is not None:
        body["tools"] = tools
        if tool_choice is not None:
            body["tool_choice"] = tool_choice
    if effective_provider in ("deepseek", "kimi", "kimi_code", "ollama"):
        body["stream_options"] = {"include_usage": True}
    body = adapt_body(body, effective_provider, config.LLM_EXTRA_PARAMS)
    usage_ctx = usage.context(effective_provider, url, body["model"])
    usage_response = None
    req = urllib.request.Request(
        url,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {config.LLM_API_KEY}",
            "Content-Type": "application/json; charset=utf-8",
            "Accept": "text/event-stream",
        },
        method="POST",
    )
    visible = VisibleTextStream()
    text_parts: list[str] = []
    tool_acc: dict[int, dict[str, Any]] = {}
    text_length = 0
    try:
        secs = min(timeout or config.LLM_TIMEOUT, 300)
        deadline = time.monotonic() + secs
        with urllib.request.urlopen(req, context=_ssl_context(), timeout=secs) as resp:
            for raw_line in _response_lines(resp, deadline):
                line = raw_line.decode("utf-8", errors="ignore").strip()
                if not line.startswith("data:"):
                    continue
                payload = line[5:].strip()
                if payload == "[DONE]":
                    break
                try:
                    event = json.loads(payload)
                except json.JSONDecodeError:
                    continue
                if event.get("usage"):
                    usage_response = event
                choices = event.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or choices[0].get("message") or {}
                for tc in delta.get("tool_calls") or []:
                    idx = int(tc.get("index", 0))
                    slot = tool_acc.setdefault(
                        idx,
                        {"id": "", "type": "function", "function": {"name": "", "arguments": ""}},
                    )
                    if tc.get("id"):
                        slot["id"] = str(tc["id"])
                    fn = tc.get("function") or {}
                    if fn.get("name"):
                        slot["function"]["name"] += str(fn["name"])
                    if fn.get("arguments"):
                        slot["function"]["arguments"] += str(fn["arguments"])
                raw_content = content_text(delta.get("content"))
                if isinstance(raw_content, str) and raw_content:
                    text_length += len(raw_content)
                    if text_length > MAX_STREAM_TEXT:
                        raise RuntimeError("模型输出过长，请分批分析")
                    chunk = visible.feed(raw_content)
                    if chunk:
                        text_parts.append(chunk)
                        if not tool_acc:
                            yield "delta", chunk
        tail = visible.finish()
        if tail:
            text_parts.append(tail)
            if not tool_acc:
                yield "delta", tail
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="ignore")[:600]
        except Exception:
            pass
        if tools is not None and _looks_like_tool_unsupported(exc.code, err_body):
            raise ToolCallingUnsupportedError(err_body or f"HTTP {exc.code}") from exc
        raise
    finally:
        usage.record(usage_ctx, usage_response)

    assembled_calls = [tool_acc[i] for i in sorted(tool_acc)]
    msg: dict[str, Any] = {"content": "".join(text_parts)}
    if visible.tool_markup:
        msg["tool_markup"] = True
    if assembled_calls:
        msg["tool_calls"] = assembled_calls
    yield "result", {"choices": [{"message": msg}]}


_DEFAULT_CHAT_COMPLETION = chat_completion
_DEFAULT_CHAT_COMPLETION_TOOLS_STREAM = chat_completion_tools_stream

def _extract_json(text: str) -> dict | None:
    text = text.strip()
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        return None
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError:
        return None


def chat_json(system: str, user: str, max_retries: int = 2, *, timeout: int | None = None) -> dict | None:
    """要求模型输出 JSON 并解析；失败自动降级重试。"""
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ]
    for attempt in range(max_retries + 1):
        kwargs = {"timeout": timeout} if timeout is not None else {}
        if attempt == 0:
            kwargs["response_format"] = {"type": "json_object"}
        result = chat_completion(messages, temperature=0.1, **kwargs)
        if result is None:
            # 可能是 response_format 不被支持，下一轮降级
            continue
        content = result.get("choices", [{}])[0].get("message", {}).get("content") or ""
        parsed = _extract_json(content)
        if parsed is not None:
            return parsed
        log.warning("LLM 返回非 JSON（第 %d 次）: %s", attempt + 1, content[:200])
    return None
