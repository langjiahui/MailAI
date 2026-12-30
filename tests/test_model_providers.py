"""Provider contract tests; never contacts a vendor or changes user configuration."""
import io
import json
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import config, system_settings
from app.llm import client
from app.llm.providers import PRESETS, completion_url, adapt_body, stored_vision_model


def main():
    assert all(p['multimodal_enabled'] for p in PRESETS)
    endpoint = 'https://api.deepseek.com/v1'
    assert stored_vision_model(endpoint, 'deepseek-v4-flash', 'kimi-for-coding', None) == 'deepseek-v4-flash'
    assert stored_vision_model(endpoint, 'deepseek-v4-flash', 'kimi-for-coding', {'provider': 'kimi_code'}) == 'kimi-for-coding'
    assert stored_vision_model('https://proxy.test', 'deepseek-v4-flash', 'kimi-for-coding', None) == 'kimi-for-coding'
    coding = adapt_body({"model":"kimi-for-coding", "temperature":0.1, "stream":True}, "kimi_code", {})
    assert "temperature" not in coding and coding["stream"] is True
    assert completion_url("https://api.kimi.com/coding/v1") == "https://api.kimi.com/coding/v1/chat/completions"
    for address, expected in [
        ('https://gateway.test', 'https://gateway.test/v1/chat/completions'),
        ('https://gateway.test/openapi/', 'https://gateway.test/openapi/v1/chat/completions'),
        ('https://api.moonshot.cn/v1/', 'https://api.moonshot.cn/v1/chat/completions'),
        ('https://gateway.test/compatible-mode/v1', 'https://gateway.test/compatible-mode/v1/chat/completions'),
        ('http://10.42.0.8:80/v1', 'http://10.42.0.8:80/v1/chat/completions'),
        ('http://10.42.0.8:80/v1/chat/completions', 'http://10.42.0.8:80/v1/chat/completions'),
        ('https://gateway.test/api/v4/chat/completions', 'https://gateway.test/api/v4/chat/completions')]:
        assert completion_url(address) == expected
    for bad in ('file:///tmp/key', 'https://user:secret@gateway.test', 'https://gateway.test?key=secret'):
        try: completion_url(bad)
        except ValueError: pass
        else: raise AssertionError(bad)
    keys = ('LLM_BASE_URL', 'LLM_MODEL', 'LLM_PROVIDER', 'LLM_API_KEY', 'LLM_EXTRA_PARAMS',
            'LLM_VERIFY_SSL', 'MULTIMODAL_MODEL', 'MULTIMODAL_ENABLED', 'MULTIMODAL_SERVICE', 'DOCUMENT_INPUT_MODE')
    old = {key: getattr(config, key) for key in keys}
    try:
        config.MULTIMODAL_SERVICE = None
        config.DOCUMENT_INPUT_MODE = 'auto'
        config.LLM_BASE_URL = 'https://old.test'
        config.LLM_PROVIDER = 'custom'
        config.LLM_API_KEY = 'old-test-key'
        config.LLM_EXTRA_PARAMS = {'legacy_param': True}
        draft = dict(provider='kimi', base_url='https://api.moonshot.cn/v1', model='kimi-k2.6',
                     api_key='new-test-key', extra_params={}, multimodal_enabled=True)
        with patch.object(client.urllib.request, 'urlopen') as http:
            rejected = system_settings.test_model({**draft, 'api_key': ''})
            assert not rejected['ok'] and '重新填写' in rejected['message']
            http.assert_not_called()
        response = {'choices': [{'message': {'content': 'OK'}, 'finish_reason': 'stop'}]}
        correct = {'choices':[{'message':{'content':'4276'}, 'finish_reason':'stop'}]}
        with patch('app.llm.vision_service.secrets.randbelow', return_value=3276), \
             patch.object(client, 'chat_completion', side_effect=[response, correct]) as test:
            assert system_settings.test_model(draft)['multimodal']['supported']
            text, image = test.call_args_list
            assert all(text.kwargs[k] == image.kwargs[k] for k in ('provider','model','base_url','api_key','verify_ssl'))
            blocks = image.args[0][0]['content']
            assert blocks[1]['image_url']['url'].startswith('data:image/png;base64,')
            assert '4276' not in blocks[0]['text']
        for corporate_model in ('Qwen2.5-72B', 'Kimi-K2.6'):
            corporate = dict(provider='custom', base_url='http://10.42.0.8:80/v1/chat/completions',
                             model=corporate_model, api_key='synthetic-corporate-key',
                             extra_params={}, multimodal_enabled=False)
            with patch.object(client.urllib.request, 'urlopen', side_effect=lambda *a, **kw: io.BytesIO(json.dumps(response).encode())) as http:
                assert system_settings.test_model(corporate)['ok']
                req = http.call_args.args[0]
                body = json.loads(req.data)
                assert req.full_url == corporate['base_url']
                assert req.get_header('Authorization') == 'Bearer synthetic-corporate-key'
                assert body['model'] == corporate_model
                assert 'thinking' not in body and 'chat_template_kwargs' not in body
        assert config.LLM_BASE_URL == 'https://old.test' and config.LLM_API_KEY == 'old-test-key'
        with patch.object(client.urllib.request, 'urlopen', side_effect=lambda *a, **kw: io.BytesIO(json.dumps(response).encode())) as http:
            assert system_settings.test_model(draft)['ok']
            req = http.call_args.args[0]
            body = json.loads(req.data)
            assert req.full_url == 'https://api.moonshot.cn/v1/chat/completions'
            assert 'temperature' not in body and 'legacy_param' not in body
            assert body['thinking'] == {'type': 'disabled'}
            assert req.get_header('Authorization') == 'Bearer new-test-key'
        with patch.object(system_settings.llm_client, 'chat_completion', side_effect=[response, RuntimeError('模型或请求参数不兼容（HTTP 400）')]) as probe:
            visual_check = system_settings.test_model(draft)
            assert visual_check['ok'] and visual_check['multimodal']['checked']
            assert not visual_check['multimodal']['supported'] and visual_check['multimodal']['text_only']
            assert probe.call_args_list[1].kwargs['model'] == draft['model']
        assert config.LLM_API_KEY == 'old-test-key'
        vault = {}
        def save_secret(key, value):
            vault[key] = value
            return True
        with tempfile.TemporaryDirectory() as td, patch.object(config, 'DATA_DIR', td), patch.object(system_settings, 'ENV_PATH', str(Path(td) / '.env')), patch.object(system_settings.db, 'add_audit_log'), patch.object(system_settings.credential_store, 'save', side_effect=save_secret), patch.object(system_settings.credential_store, 'load', side_effect=lambda key: vault.get(key, '')):
            # Existing installations predate verification tracking. A valid active
            # config with no profile/marker must stay usable after an upgrade.
            assert system_settings._current_model_verified(), 'legacy active configuration should remain verified'
            system_settings.save_model(draft)
            from dotenv import dotenv_values
            saved = dotenv_values(Path(td) / '.env')
            assert saved['LLM_PROVIDER'] == 'kimi' and saved['LLM_EXTRA_PARAMS'] == '{}'
            assert config.LLM_API_KEY == 'new-test-key'
            assert system_settings._current_model_verified(), 'successful draft test should mark the saved configuration verified'
            assert not config.MULTIMODAL_ENABLED
            assert system_settings._model_profiles()['kimi']['vision_status']=='text_only'
            # A gateway that ignores image blocks and always answers OK is not image-capable.
            with patch.object(client, 'chat_completion', return_value=response):
                assert system_settings.test_model(draft)['multimodal']['text_only']
            with patch('app.llm.vision_service.secrets.randbelow', return_value=3276), \
                 patch.object(client,'chat_completion',side_effect=[response,correct]):
                assert system_settings.test_model(draft)['multimodal']['supported']
            system_settings.save_model(draft)
            assert config.MULTIMODAL_ENABLED and system_settings._model_profiles()['kimi']['vision_status']=='supported'
            profiles = json.loads(Path(td, 'model_profiles.json').read_text())
            assert profiles['kimi']['verification_status'] == 'verified'
            system_settings.save_model({**draft, 'api_key': ''})
            assert config.LLM_API_KEY == 'new-test-key'
            system_settings.save_model({'provider': 'custom'})
            assert config.LLM_API_KEY == 'old-test-key'
            assert system_settings._current_model_verified(), 'legacy active configuration should remain trusted'
            assert config.LLM_BASE_URL == 'https://old.test'
            system_settings.save_model({
                'provider': 'custom', 'base_url': 'https://changed.test/v1',
                'model': 'changed-model', 'api_key': 'changed-test-key', 'extra_params': {}
            })
            assert not system_settings._current_model_verified(), 'newly changed configuration must remain unverified'
            profiles = json.loads(Path(td, 'model_profiles.json').read_text())
            assert profiles['custom']['verification_status'] == 'unverified'
            system_settings.save_model({'provider': 'kimi'})
            assert config.LLM_API_KEY == 'new-test-key'
            assert config.LLM_MODEL == draft['model']
            profile_text = Path(td, 'model_profiles.json').read_text()
            assert 'new-test-key' not in profile_text and 'old-test-key' not in profile_text
            assert not system_settings.test_model({**draft, 'base_url':'https://unrelated.test', 'api_key':''})['ok']
            # Reuse a saved provider only by explicit selection and exact endpoint.
            service = dict(provider='custom', base_url='https://changed.test/v1', use_saved=True)
            split = dict(draft, multimodal_model=draft['model'], vision_service=service)
            with patch('app.llm.vision_service.secrets.randbelow', return_value=3276), \
                 patch.object(client, 'chat_completion', side_effect=[response, correct]) as calls:
                assert system_settings.test_model(split)['multimodal']['supported']
                assert [c.kwargs['api_key'] for c in calls.call_args_list] == ['new-test-key','changed-test-key']
                assert [c.kwargs['base_url'] for c in calls.call_args_list] == [draft['base_url'],service['base_url']]
                system_settings.save_model(split)
                assert system_settings._current_model_verified()
                from app.assistant_documents import connection_snapshot, transport
                connection = connection_snapshot()
                assert transport(connection)['api_key'] == 'new-test-key'
                assert transport(connection, visual=True)['api_key'] == 'changed-test-key'
                assert 'changed-test-key' not in Path(td,'model_profiles.json').read_text()
                assert 'changed-test-key' not in Path(td,'.env').read_text()
                assert 'api_key' not in config.MULTIMODAL_SERVICE
                assert json.loads(dotenv_values(Path(td)/'.env')['MULTIMODAL_SERVICE']) == config.MULTIMODAL_SERVICE
                for reuse in (True, False):
                    wrong = dict(service, base_url='https://unrelated.test',use_saved=reuse)
                    assert not system_settings.test_model(dict(split,vision_service=wrong))['ok']
                assert calls.call_count == 2
                system_settings.save_model(draft)
                assert connection_snapshot()['vision_service'] is None
        with tempfile.TemporaryDirectory() as td, patch.object(config, 'DATA_DIR', td):
            legacy_profile = {key: value for key, value in system_settings._model_values({}).items() if key != 'api_key'}
            Path(td, 'model_profiles.json').write_text(json.dumps({'kimi': legacy_profile}), encoding='utf-8')
            assert system_settings._current_model_verified(), 'legacy saved profile should remain verified'
        sse = b'data: {"choices":[{"delta":{"reasoning_content":"hidden"}}]}\n\ndata: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n'
        with patch.object(client.urllib.request, 'urlopen', return_value=io.BytesIO(sse)) as http:
            assert ''.join(client.chat_completion_stream([{'role':'user','content':'hi'}])) == 'OK'
            body = json.loads(http.call_args.args[0].data)
            assert body['stream'] is True and 'temperature' not in body
        with patch.object(client.urllib.request, 'urlopen', side_effect=HTTPError('https://test', 401, 'secret', {}, io.BytesIO(b''))):
            result = system_settings.test_model(draft)
            assert not result['ok'] and '401' in result['message'] and 'secret' not in result['message']
        for malformed in ({}, {'choices': []}, {'choices': [{'message': {'content': ''}}]}):
            with patch.object(client, 'chat_completion', return_value=malformed):
                assert not system_settings.test_model(draft)['ok']
        with patch.object(client.urllib.request, 'urlopen', side_effect=lambda *a, **kw: io.BytesIO(json.dumps(response).encode())) as http:
            client.chat_completion([{'role':'user','content':'hi'}], provider='deepseek', model='deepseek-v4-flash', extra_params={})
            assert json.loads(http.call_args.args[0].data)['thinking']['type'] == 'disabled'
        other = dict(provider='other', base_url='https://vendor.test/compatible-mode/v1',
                     model='vendor-model', api_key='vendor-test-key', extra_params={'temperature': None, 'enable_thinking': False})
        with patch.object(client.urllib.request, 'urlopen', side_effect=lambda *a, **kw: io.BytesIO(json.dumps(response).encode())) as http:
            assert system_settings.test_model(other)['ok']
            req = http.call_args.args[0]
            body = json.loads(req.data)
            assert req.full_url == 'https://vendor.test/compatible-mode/v1/chat/completions'
            assert body['model'] == 'vendor-model' and 'temperature' not in body
            assert body['enable_thinking'] is False and 'thinking' not in body
        print('provider URL, key isolation, persistence, HTTP errors, JSON and SSE: PASS')
    finally:
        for key, value in old.items(): setattr(config, key, value)

if __name__ == '__main__': main()
