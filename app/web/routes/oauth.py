"""Configuration and native OAuth session control. Tokens never leave the server."""

from fastapi import APIRouter, HTTPException
from ... import mail_bootstrap, oauth_mail, system_settings

router = APIRouter()


def checked(fn, *args):
    try:
        return fn(*args)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/api/oauth/clients")
def clients():
    return oauth_mail.clients()


@router.post("/api/oauth/clients")
def save_client(payload: dict):
    return checked(
        oauth_mail.save_client,
        payload.get("provider"),
        payload.get("client_id"),
        payload.get("client_secret") or "",
    )


@router.post("/api/oauth/start")
def begin(payload: dict):
    return checked(oauth_mail.begin, payload.get("provider"), payload.get("user") or "")


@router.get("/api/oauth/status")
def status(state: str):
    return oauth_mail.status(state)


@router.post("/api/oauth/cancel")
def cancel(payload: dict):
    return oauth_mail.cancel(payload.get("state") or "")


@router.post("/api/oauth/complete")
def complete(payload: dict):
    result = checked(oauth_mail.complete, payload.get("state") or "")
    result.update(mail_bootstrap.start(result, defer=payload.get("defer_initialization") is True))
    return {**result, "config": system_settings.login_config()}
