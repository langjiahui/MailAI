"""Route visual inputs using a pinned endpoint, without borrowing a text API key."""
import base64
import hashlib
import io
import re
import secrets
from urllib.parse import urlsplit

from .. import config, credential_store
from .providers import KEYLESS_PLACEHOLDER, KEYLESS_PROVIDERS, PRESETS, completion_url


def public(service):
    if service is None:
        return None
    return {k: service[k] for k in ('base_url', 'provider', 'verify_ssl') if k in service}


def vault_id(owner, service):
    endpoint = completion_url(service['base_url'])
    key = '\n'.join((owner, service['provider'], endpoint))
    return 'vision-profile:' + hashlib.sha256(key.encode()).hexdigest()


def resolve(owner, service, profiles=None):
    if service is None:
        return None
    provider = service.get('provider')
    if provider not in {p['id'] for p in PRESETS}:
        raise ValueError('请选择视觉服务商')
    url = service.get('base_url', '').strip()
    endpoint = completion_url(url)
    key = (service.get('api_key') or '').strip()
    result = dict(base_url=url, provider=provider, verify_ssl=bool(service.get('verify_ssl', True)))
    if not key and provider in KEYLESS_PROVIDERS:
        key = KEYLESS_PLACEHOLDER
    if not key and service.get('use_saved'):
        # Only the explicit "use saved provider" choice may copy an existing key.
        saved = (profiles or {}).get(provider)
        if not saved or completion_url(saved['base_url']) != endpoint:
            raise ValueError('地址已变更，请重新填写视觉服务的 API Key')
        key = credential_store.load('model-profile:' + provider)
        if not key:
            raise ValueError('无法取得已保存的服务密钥，请填写视觉服务的 API Key')
    if not key:
        key = credential_store.load(vault_id(owner, result))
    if not key:
        raise ValueError('请填写视觉服务的 API Key，或重新选择已保存的服务')
    return dict(result, api_key=key, extra_params={})


def snapshot():
    """Do not break text-only questions if the separate credential is locked."""
    if config.MULTIMODAL_SERVICE is None:
        return None
    try:
        return resolve(config.LLM_PROVIDER, config.MULTIMODAL_SERVICE)
    except ValueError:
        return {}


def _probe_image():
    """Only the image contains the answer. A gateway that drops images cannot just echo OK."""
    from PIL import Image, ImageDraw, ImageFont
    code = str(1000 + secrets.randbelow(9000))
    image = Image.new('RGB', (320, 144), 'white')
    # Pillow bundles its own font. No system font or OCR framework is needed.
    try:
        font = ImageFont.load_default(size=92)
    except (TypeError, OSError, ImportError):  # Pillow 10.0 or builds without FreeType
        font = ImageFont.load_default()
    mask = Image.new('L', image.size)
    ImageDraw.Draw(mask).text((0, 0), code, font=font, fill=255)
    digits = mask.crop(mask.getbbox()).resize((232, 82), Image.Resampling.LANCZOS)
    image.paste('black', (44, 31, 276, 113), digits)
    data = io.BytesIO()
    image.save(data, format='PNG')
    return code, 'data:image/png;base64,' + base64.b64encode(data.getvalue()).decode('ascii')


def probe(target, model):
    from . import client
    validate(target, model)
    code, url = _probe_image()
    messages = [{'role': 'user', 'content': [
        {'type': 'text', 'text': '只回复图片中的四位数字，不要解释。'},
        {'type': 'image_url', 'image_url': {'url': url}},
    ]}]
    response = client.chat_completion(messages, temperature=0, max_tokens=512, timeout=30,
                                      raise_errors=True, **{**target, 'model': model})
    choices = response.get('choices') if isinstance(response, dict) else None
    choice = choices[0] if isinstance(choices, list) and choices and isinstance(choices[0], dict) else {}
    msg = choice.get('message')
    answer = msg.get('content') if isinstance(msg, dict) else None
    return (isinstance(answer, str) and choice.get('finish_reason') != 'length'
            and re.sub(r'\D', '', answer) == code)


def validate(target, model):
    if not target:
        raise ValueError('视觉服务未就绪，请在 AI 服务中重新验证视觉连接。')
    if (urlsplit(target.get('base_url', '')).hostname == 'api.deepseek.com'
            and model.lower().startswith('kimi')):
        raise ValueError('Kimi 模型与 DeepSeek 地址不匹配。请共用支持图片的文本模型，或指定其他视觉服务。')
    return target
