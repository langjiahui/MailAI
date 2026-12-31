"""Offline PKCE, loopback state checks, secret storage, refresh and auth integration."""

import sys, tempfile, threading, time, json
from pathlib import Path
from urllib.parse import urlsplit, parse_qs, urlencode
from urllib.request import urlopen
from urllib.error import HTTPError
from unittest.mock import patch, MagicMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import config, oauth_mail as oauth, system_settings


def main():
    from fastapi.testclient import TestClient
    from app.web.server import app
    http = TestClient(app, base_url="http://127.0.0.1")
    with tempfile.TemporaryDirectory() as root:
        vault = {}
        exchange = []

        def fake_exchange(provider, fields):
            exchange.append((provider, dict(fields)))
            return {
                "access_token": "test-access",
                "refresh_token": "test-refresh",
                "expires_in": 3600,
            }

        def save(key, value):
            vault[key] = value
            return True

        with (
            patch.object(oauth, "USER_DIR", Path(root)),
            patch.multiple(config, **{key:getattr(config, key) for key in dir(config) if key.isupper()}),
            patch.multiple(system_settings, ENV_PATH=str(Path(root)/".env"),
                           REGISTRY_PATH=str(Path(root)/"accounts.json"),
                           ACCOUNTS_DIR=str(Path(root)/"accounts")),
            patch.object(oauth.credential_store, "save", side_effect=save),
            patch.object(
                oauth.credential_store,
                "load",
                side_effect=lambda key: vault.get(key, ""),
            ),
            patch.object(
                oauth.credential_store,
                "delete",
                side_effect=lambda key: vault.pop(key, None),
            ),
            patch.object(oauth, "_exchange", side_effect=fake_exchange),
        ):
            oauth._tokens.clear()
            oauth._flows.clear()
            oauth.save_client("google", "client-id", "test-secret")
            assert "test-secret" not in (Path(root) / "oauth-clients.json").read_text()
            with patch.object(oauth.credential_store, "save", return_value=False):
                try:
                    oauth.save_client("google", "candidate-id", "candidate-secret")
                    assert False
                except ValueError:
                    pass
            assert oauth.clients() == {"google": {"client_id": "client-id"}}
            assert vault["oauth-client:google"] == "test-secret"
            flow = oauth.begin("google", "me@example.test")
            fields = parse_qs(urlsplit(flow["url"]).query)
            assert (
                fields["code_challenge_method"] == ["S256"]
                and "code_verifier" not in fields
            )
            assert fields["redirect_uri"] == [flow["redirect_uri"]] and fields[
                "access_type"
            ] == ["offline"]
            try:
                urlopen(flow["redirect_uri"] + "?state=wrong&code=untrusted")
                assert False
            except HTTPError as exc:
                assert exc.code == 400
            assert oauth.status(flow["state"])["status"] == "waiting"
            urlopen(
                flow["redirect_uri"]
                + "?"
                + urlencode({"state": flow["state"], "code": "synthetic-code"})
            ).read()
            assert oauth.status(flow["state"]) == {"status": "ready", "message": ""}
            assert (
                exchange[0][1]["code_verifier"]
                and exchange[0][1]["client_secret"] == "test-secret"
            )
            assert "access_token" not in json.dumps(oauth.status(flow["state"]))
            with (
                patch.object(
                    system_settings, "test_mail_connection", return_value={"ok": True}
                ) as verify,
                patch.object(system_settings.smtp_client, "test_connection", return_value={"ok": True}) as send,
                patch.object(system_settings, "public_config", return_value={}),
                patch.object(
                    system_settings, "_account_key", return_value="oauth-account"
                ),
            ):
                def saving(key, value):
                    # Once the OS save is in flight, cancellation must report
                    # the real pending status and never claim it was stopped.
                    pending = http.post("/api/oauth/cancel", json={"state": flow["state"]})
                    assert pending.json()["status"] == "committing"
                    return save(key, value)
                with patch.object(oauth.credential_store, "save", side_effect=saving), \
                     patch("app.mail_bootstrap.start", return_value={"initialization_deferred": True}) as start:
                    response = http.post("/api/oauth/complete", json={
                        "state": flow["state"], "defer_initialization": True})
                    assert response.json()["ok"] and response.json()["initialization_deferred"]
                    assert response.json()["config"] == {}
                    assert "test-access" not in response.text and "test-refresh" not in response.text
                    assert start.call_args.kwargs["defer"] is True
                verify.assert_called_once()
                send.assert_called_once()
                assert verify.call_args.args[0]["oauth_token"] == "test-access"
                assert send.call_args.args[0]["oauth_token"] == "test-access"
                assert oauth.status(flow["state"])["status"] == "complete"
                assert oauth.cancel(flow["state"])["account_id"] == "oauth-account"
                assert oauth.status(flow["state"])["status"] == "complete"
                assert "tokens" not in oauth._flows[flow["state"]]
                assert "test-access" not in Path(system_settings.ENV_PATH).read_text()
                assert "test-refresh" not in Path(system_settings.REGISTRY_PATH).read_text()
                try:
                    oauth.complete(flow["state"])
                    assert False
                except ValueError:
                    pass

                # Cancellation/expiration during the callback may race either
                # the provider's success or an exception returned late.
                def callback(session):
                    urlopen(session["redirect_uri"] + "?" + urlencode(
                        {"state": session["state"], "code": "fixture"}), timeout=5).read()

                for terminal in ("canceled", "expired", "late-error"):
                    pending = oauth.begin("google", "me@example.test")
                    pending_state = pending["state"]
                    entry = oauth._flows[pending_state]
                    def late_exchange(provider, fields):
                        if terminal == "expired":
                            entry["created"] -= 601
                        else:
                            assert oauth.cancel(pending_state)["status"] == "canceled"
                        if terminal == "late-error":
                            raise ValueError("fixture")
                        return fake_exchange(provider, fields)
                    with patch.object(oauth, "_exchange", side_effect=late_exchange):
                        callback(pending)
                    assert oauth.status(pending_state)["status"] == ("expired" if terminal == "expired" else "canceled")
                    assert "tokens" not in entry

                # Login failure must leave the previous token, mailbox and
                # startup files intact, including when reconnecting this account.
                vault_before = dict(vault)
                cached_before = dict(oauth._tokens["oauth-account"])
                files = [Path(system_settings.REGISTRY_PATH), Path(system_settings.ENV_PATH)]
                files_before = [p.read_bytes() for p in files]
                for failure in ("cancel", "expire", "db", "vault", "registry"):
                    pending = oauth.begin("google", "me@example.test")
                    callback(pending)
                    state = pending["state"]
                    entry = oauth._flows[state]
                    entry["tokens"]["access_token"] = "candidate"
                    before_smtp = send.call_count
                    if failure == "cancel":
                        simulate = patch.object(system_settings, "test_mail_connection",
                                                side_effect=lambda values: oauth.cancel(state))
                    elif failure == "expire":
                        simulate = patch.object(system_settings, "test_mail_connection",
                                                side_effect=lambda values: entry.update(created=time.time()-601) or {"ok": True})
                    elif failure == "vault":
                        simulate = patch.object(oauth.credential_store, "save", return_value=False)
                    elif failure == "registry":
                        simulate = patch.object(system_settings, "_save_registry", side_effect=OSError("fixture"))
                    else:
                        simulate = patch.object(system_settings.db, "init_db", side_effect=OSError("fixture"))
                    with simulate:
                        try:
                            oauth.complete(state)
                            assert False
                        except ValueError as exc:
                            assert "candidate" not in str(exc)
                    assert oauth.status(state)["status"] == {"cancel":"canceled","expire":"expired"}.get(failure, "failed")
                    if failure in ("cancel", "expire"):
                        assert send.call_count == before_smtp
                    assert "tokens" not in entry
                    assert vault == vault_before
                    assert oauth._tokens["oauth-account"] == cached_before
                    assert [p.read_bytes() for p in files] == files_before
                pending = oauth.begin("google", "me@example.test")
                callback(pending)
                state = pending["state"]
                entry = oauth._flows[state]
                entry["timer"].cancel()
                oauth._expire_ready(state)
                assert "tokens" not in entry and oauth.status(state)["status"] == "expired"
            assert oauth.access_token("oauth-account") == "test-access"
            oauth._tokens["oauth-account"]["expires_at"] = 0
            outputs = []
            threads = [
                threading.Thread(
                    target=lambda: outputs.append(oauth.access_token("oauth-account"))
                )
                for _ in range(8)
            ]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            assert (
                outputs == ["test-access"] * 8
                and sum(f["grant_type"] == "refresh_token" for _, f in exchange) == 1
            )
            client = MagicMock()
            oauth.imap_login(
                client, "me@example.test", "unused", values={"oauth_token": "token"}
            )
            client.oauth2_login.assert_called_once_with("me@example.test", "token")
            assert not client.login.called
            smtp = MagicMock()
            oauth.smtp_login(
                smtp, "me@example.test", "unused", values={"oauth_token": "token"}
            )
            args = smtp.auth.call_args[0]
            assert (
                args[0] == "XOAUTH2"
                and args[1]() == "user=me@example.test\x01auth=Bearer token\x01\x01"
            )
            assert args[1](b"challenge") == ""
            oauth.forget("oauth-account")
            assert not oauth.available("oauth-account")
            flow = oauth.begin("google", "me@example.test")
            oauth.cancel(flow["state"])
            assert oauth.status(flow["state"])["status"] == "canceled"
            flow = oauth.begin("google", "me@example.test")
            oauth._flows[flow["state"]]["created"] = time.time() - 601
            assert oauth.status(flow["state"])["status"] == "expired"
            try:
                oauth.save_client("google", "bad id")
                assert False
            except ValueError:
                pass
            # Failure to save rotated tokens must not overwrite the in-memory credential.
            oauth._tokens["x"] = {
                "provider": "google",
                "refresh_token": "old",
                "access_token": "old",
                "expires_at": 0,
            }
            with patch.object(oauth.credential_store, "save", return_value=False):
                try:
                    oauth.access_token("x")
                    assert False
                except ValueError:
                    pass
                assert oauth._tokens["x"]["refresh_token"] == "old"
    print(
        "PASS OAuth: PKCE, state, expiration, cancellation, vault storage, serialized refresh and XOAUTH2"
    )


if __name__ == "__main__":
    main()
