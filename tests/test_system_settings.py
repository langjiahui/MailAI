"""系统配置掩码、账号级存储隔离和退出测试（不连接真实邮箱）。"""
import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import config, system_settings
from app.account_context import snapshot, use


def check_failed_logins(first, second):
    from fastapi.testclient import TestClient
    from app.web.routes import system as route
    from app.web.server import app

    client = TestClient(app, base_url="http://127.0.0.1")
    path = "/api/system/mail/login"
    paths = [Path(system_settings.REGISTRY_PATH), Path(system_settings.ENV_PATH)]
    before = [file.read_bytes() for file in paths]
    sessions = dict(system_settings._session_credentials)
    runtime = {k: v for k, v in vars(config).items()
               if k.startswith(("IMAP_", "SMTP_")) or k in ("DB_PATH", "RAW_DIR")}

    def unchanged():
        assert [file.read_bytes() for file in paths] == before
        assert sessions == system_settings._session_credentials
        assert all(getattr(config, key) == value for key, value in runtime.items())

    with patch.object(route.pipeline, "is_fetch_running", return_value=False), \
         patch.object(route.mail_bootstrap, "start", return_value={"initialization_started": False}) as start:
        with patch.object(system_settings, "test_mail_connection") as test:
            for invalid in ({"port": 0}, {"port": 65536}, {"smtp_port": -1}, {"smtp_port": True},
                            {"smtp_starttls": True, "smtp_ssl": True}, {"host": "https://server.test/"}):
                response = client.post(path, json={**second, **invalid})
                assert response.status_code == 422 and second["password"] not in response.text
            response = client.post(path, json={"password": second["password"]})
            assert response.status_code == 422 and second["password"] not in response.text
            test.assert_not_called()
        for failure, expected, rejected in (
            (TimeoutError("TLS handshake timed out"), "连接超时", False),
            (OSError("certificate verify failed"), "证书校验失败", False),
            (OSError("[SSL: WRONG_VERSION_NUMBER]"), "加密连接失败", False),
            (OSError("temporary failure in name resolution"), "无法解析", False),
            (ValueError("invalid credentials"), "授权码验证失败", True),
            (ValueError("登录失败"), "授权码验证失败", True),
        ):
            with patch.object(system_settings, "test_mail_connection", side_effect=failure):
                response = client.post(path, json=second)
                assert response.status_code == 400 and expected in response.json()["detail"]
                assert ("X-MailAI-Credential-Rejected" in response.headers) == rejected
                unchanged()
        with patch.object(system_settings.credential_store, "save", return_value=True) as save:
            for target, name in [(system_settings.db, "init_db"), (system_settings.db, "get_sync_job"),
                                 (system_settings, "_persist"), (system_settings, "_save_registry")]:
                with patch.object(target, name, side_effect=OSError("fixture-private-path")):
                    response = client.post(path, json=first if name == "get_sync_job" else second)
                    assert response.status_code == 400 and "磁盘" in response.json()["detail"]
                    assert "fixture-private-path" not in response.text
                    unchanged()
            save.assert_not_called()
        # A denied vault must not silently downgrade a login or account edit.
        account_id = system_settings._account_key(first["host"], first["user"])
        for endpoint in (path, "/api/system/mail/account/update"):
            with patch.object(system_settings.smtp_client, "test_connection", return_value={"ok": True}):
                response = client.post(endpoint, json={**first, "account_id": account_id,
                                       "password": "fixture-replacement", "allow_session_fallback": False})
            assert response.status_code == 400 and "凭据库" in response.json()["detail"]
            assert response.headers["X-MailAI-Credential-Storage-Failed"] == "1"
            unchanged()
        start.assert_not_called()
        with patch.object(system_settings, "public_config", side_effect=OSError("fixture")):
            response = client.post(path, json={**first, "allow_session_fallback": True,
                                               "defer_initialization": True})
            result = response.json()
            assert result["ok"] and result["config"] is None and result["credential_warning"]
            assert start.call_args.kwargs["defer"] is True
            assert result["account_id"] == account_id
        # Unlock from the welcome page is allowed before there is a current
        # identity. It must actually set runtime credentials and start once.
        start.reset_mock()
        with patch.object(config, "IMAP_PASSWORD", ""), patch("app.mailbox_jobs.poll_all") as poll:
            response = client.post("/api/system/mail/switch", json={"account_id": account_id})
            result = response.json()
            assert response.status_code == 200 and result["config"]["mail"]["logged_in"]
            assert result["initialization_needed"] and not result["auto_sync_paused"]
            assert config.IMAP_PASSWORD == first["password"]
            start.assert_called_once()
            poll.assert_not_called()


def main():
    names = [k for k in vars(config) if k.startswith(("IMAP_", "SMTP_")) or k in ("DB_PATH", "RAW_DIR", "LLM_API_KEY")]
    old = {name: getattr(config, name) for name in names}
    old_paths = (system_settings.ENV_PATH, system_settings.REGISTRY_PATH, system_settings.ACCOUNTS_DIR)
    old_test = system_settings.test_mail_connection
    old_smtp_test = system_settings.smtp_client.test_connection
    with tempfile.TemporaryDirectory() as td, \
         patch.object(system_settings.credential_store, "save", return_value=False), \
         patch.object(system_settings.credential_store, "load", return_value="") as load_credential, \
         patch.object(system_settings.credential_store, "delete") as delete_credential:
        try:
            system_settings.ENV_PATH = os.path.join(td, ".env")
            system_settings.REGISTRY_PATH = os.path.join(td, "registry.json")
            system_settings.ACCOUNTS_DIR = os.path.join(td, "accounts")
            system_settings.test_mail_connection = lambda values: {"ok": True, "folders": 5}
            system_settings.smtp_client.test_connection = lambda values: {"ok": True, "host": values["smtp_host"]}
            config.LLM_API_KEY = "sk-1234567890-secret"

            # “测试连接”必须使用尚未保存的表单值，且不得把测试草稿写入配置文件。
            draft_model = {"base_url": "https://draft.example.test/openapi", "model": "draft-model",
                           "multimodal_model": "draft-vision", "api_key": "draft-secret",
                           "verify_ssl": False}
            model_response = {"choices": [{"message": {"content": "OK"}}]}
            with patch.object(system_settings.llm_client, "chat_completion",
                              return_value=model_response) as model_call:
                assert system_settings.test_model(draft_model)["ok"] is True
            text_call, vision_call = model_call.call_args_list
            kwargs = text_call.kwargs
            assert kwargs["base_url"] == draft_model["base_url"]
            assert kwargs["model"] == draft_model["model"]
            assert kwargs["api_key"] == draft_model["api_key"]
            assert kwargs["verify_ssl"] is False
            assert vision_call.kwargs["model"] == draft_model["multimodal_model"]
            assert isinstance(vision_call.args[0][0]["content"], list)
            assert not os.path.exists(system_settings.ENV_PATH), "测试连接不应保存表单草稿"

            first = {"host": "imap.example.test", "port": 993, "user": "one@example.test",
                     "password": "password-one", "ssl": True, "verify_ssl": True,
                     "smtp_host": "smtp.example.test", "smtp_port": 465, "smtp_ssl": True,
                     "smtp_starttls": False, "smtp_verify_ssl": True}
            second = {**first, "user": "two@example.test", "password": "password-two"}
            # IMAP success is enough to enter the mailbox; SMTP can be repaired later.
            system_settings.smtp_client.test_connection = lambda values: (_ for _ in ()).throw(OSError('smtp unavailable'))
            first_result = system_settings.login_mail(first)
            assert first_result['smtp']['ok'] is False and first_result['smtp_warning']
            assert system_settings.current_smtp_verified() is False
            assert first_result['credential_warning']
            assert 'password-one' not in open(system_settings.ENV_PATH).read()
            assert system_settings.account_password(first_result['account_id']) == 'password-one'
            check_failed_logins(first, second)
            system_settings.smtp_client.test_connection = lambda values: {"ok": True, "host": values["smtp_host"]}
            first_db = config.DB_PATH
            second = {**second, "port": 7993, "smtp_port": 587, "smtp_ssl": False,
                      "smtp_starttls": True, "smtp_verify_ssl": False}
            second_result = system_settings.login_mail(second)
            second_db = config.DB_PATH
            assert first_db != second_db
            assert os.path.exists(first_db) and os.path.exists(second_db)
            with use(snapshot(first_result['account_id'])):
                assert not system_settings.current_smtp_verified()
            assert system_settings.current_smtp_verified()
            with patch.object(system_settings.db, 'init_db', side_effect=OSError('db unavailable')):
                try:
                    system_settings.switch_mail_account(first_result['account_id'])
                    assert False
                except system_settings.MailConnectionError as exc:
                    assert exc.stage == "storage"
            assert config.DB_PATH == second_db
            assert system_settings._load_registry()['last_account'] == second_result['account_id']

            public = system_settings.public_config()
            assert "password-two" not in str(public)
            assert "sk-1234567890-secret" not in str(public)
            assert public["mail"]["logged_in"] is True
            assert all(item['credential_storage'] == 'session' for item in public['accounts'])
            second_public = next(item for item in public["accounts"] if item["user"] == second["user"])
            assert all(second_public[key] == value for key, value in second.items() if key != "password")
            assert second_public["smtp_verified"] is True
            assert not {"password", "raw_dir", "db_path", "oauth_token"}.intersection(second_public)
            # A stale vault entry must not supersede the freshly entered secret.
            with patch.object(system_settings.credential_store, 'load', return_value='stale-password'):
                assert snapshot(first_result['account_id'])['IMAP_PASSWORD'] == 'password-one'
                session_password = system_settings._session_credentials.pop(first_result['account_id'])
                assert system_settings.account_password(first_result['account_id']) == ''
                system_settings._session_credentials[first_result['account_id']] = session_password

            # 在设置中维护非当前账号，只更新凭据，不得偷偷切换当前邮箱。
            first_id = next(item["id"] for item in public["accounts"] if item["user"] == first["user"])
            with patch.object(system_settings.credential_store, "save", return_value=True):
                updated = system_settings.update_mail_account(first_id, {**first, "password": "new-password-one"})
            assert updated["active_unchanged"] is False
            assert config.IMAP_USER == second["user"] and config.DB_PATH == second_db
            assert system_settings._load_registry()["last_account"] != first_id

            # 浏览账号时只持久化下次启动偏好，不得中断当前请求的数据库上下文。
            load_credential.return_value = 'new-password-one'
            remembered = system_settings.remember_mail_account(first_id)
            assert remembered['account_id'] == first_id
            assert config.IMAP_USER == second['user'] and config.DB_PATH == second_db
            assert system_settings._load_registry()['last_account'] == first_id
            public = system_settings.public_config()
            assert next(item for item in public['accounts'] if item['id'] == first_id)['active'] is True

            # 模拟覆盖安装后浏览器状态丢失：配置里仍是旧账号，也必须恢复持久化偏好。
            config.IMAP_USER = second['user']
            config.IMAP_PASSWORD = ''
            before = Path(system_settings.REGISTRY_PATH).read_bytes()
            with patch.object(system_settings.db, "init_db", side_effect=OSError("fixture")):
                system_settings.initialize_current_account()
            assert config.IMAP_PASSWORD == "" and config.DB_PATH == second_db
            assert Path(system_settings.REGISTRY_PATH).read_bytes() == before
            assert not any(item['active'] for item in system_settings.public_config()['accounts'])
            system_settings.initialize_current_account()
            assert config.IMAP_USER == first['user'] and config.DB_PATH == first_db
            load_credential.return_value = 'password-two'
            system_settings.remember_mail_account(next(item['id'] for item in public['accounts'] if item['user'] == second['user']))

            # 模拟重启：配置中没有当前账号时，自动恢复最近的可用已保存账号。
            config.IMAP_USER = ""
            config.IMAP_PASSWORD = ""
            load_credential.return_value = "password-two"
            system_settings.initialize_current_account()
            assert config.IMAP_USER == second["user"] and config.IMAP_PASSWORD == "password-two"
            assert config.DB_PATH == second_db
            load_credential.return_value = ""

            system_settings.logout_mail(clear_history=False)
            assert config.IMAP_USER == "" and config.IMAP_PASSWORD == ""
            logged_out = system_settings.public_config()
            assert logged_out["mail"]["logged_in"] is False
            assert len(logged_out["accounts"]) == 1
            assert logged_out["accounts"][0]["user"] == first["user"]
            assert os.path.exists(second_db), "保留历史时不应删除账号数据库"
            delete_credential.assert_called_once()

            # 已退出且只剩一个可见账号时，也应能直接移除；保留历史但不再显示账号卡片。
            first_id = logged_out["accounts"][0]["id"]
            first_db_path = first_db
            inactive_result = system_settings.logout_mail(clear_history=False, account_id=first_id)
            assert inactive_result["user"] == first["user"]
            assert os.path.exists(first_db_path)
            assert system_settings.public_config()["accounts"] == []

            system_settings.login_mail(second)
            second_raw = config.RAW_DIR
            with open(os.path.join(second_raw, "sample.eml"), "wb") as f:
                f.write(b"mail")
            result = system_settings.logout_mail(clear_history=True)
            assert result["history_cleared"] is True
            assert not os.path.exists(second_db) and not os.path.exists(second_raw)
            cleared = system_settings.public_config()
            assert all(item["user"] != second["user"] for item in cleared["accounts"])
        finally:
            system_settings._session_credentials.clear()
            system_settings.test_mail_connection = old_test
            system_settings.smtp_client.test_connection = old_smtp_test
            system_settings.ENV_PATH, system_settings.REGISTRY_PATH, system_settings.ACCOUNTS_DIR = old_paths
            for name, value in old.items():
                setattr(config, name, value)
    print("✅ 系统配置掩码与邮箱账号隔离测试通过")


if __name__ == "__main__":
    main()
