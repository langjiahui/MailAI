"""Validated endpoints for the client-wide companion journal."""
from typing import Annotated, Literal
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from ... import companion_growth as growth
from ... import companion_gifts as gifts

router = APIRouter()
EventToken = Annotated[str, Field(min_length=8, max_length=80, pattern=r'^[a-zA-Z0-9-]+$')]


class Pat(BaseModel):
    model_config = {'extra': 'forbid'}
    token: EventToken


class Heartbeat(BaseModel):
    token: EventToken
    active: int = Field(default=0, ge=0, le=30)
    reading: int = Field(default=0, ge=0, le=30)
    clicks: int = Field(default=0, ge=0, le=10)
    email_id: int | None = Field(default=None, gt=0)
    learn: str = Field(default='', max_length=80, pattern=r'^[a-zA-Z0-9._-]*$')


class Purchase(BaseModel):
    item: str = Field(max_length=32)
    token: str = Field(default='', max_length=80, pattern=r'^[a-zA-Z0-9-]*$')


class Outfit(BaseModel):
    slot: Literal['palette', 'accessory', 'effect', 'theme', 'frame', 'typeface', 'pointer', 'head', 'face', 'neck', 'body', 'bag', 'back']
    item: str = Field(default='', max_length=32)


class WardrobeLook(BaseModel):
    model_config = {'extra': 'forbid'}
    head: str = Field(default='', max_length=32)
    face: str = Field(default='', max_length=32)
    neck: str = Field(default='', max_length=32)
    body: str = Field(default='', max_length=32)
    bag: str = Field(default='', max_length=32)
    back: str = Field(default='', max_length=32)
    palette: str = Field(default='', max_length=32)
    effect: str = Field(default='', max_length=32)

    def outfit(self):
        slots = {'face', 'bag'}
        return self.model_dump(exclude=set() if slots & self.model_fields_set else slots)


class RestoreOutfit(BaseModel):
    model_config = {'extra': 'forbid'}
    look: WardrobeLook
    expected: WardrobeLook


class Style(BaseModel):
    style: Literal['nature', 'ranger']


class Collection(BaseModel):
    collection: Literal['post', 'cloud', 'star']


class Preference(BaseModel):
    enabled: bool


class Gift(BaseModel):
    code: str = Field(min_length=1, max_length=gifts.MAX_CODE)


def checked(action, *args):
    try:
        return action(*args)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get('/api/companion/growth')
def status():
    return growth.snapshot()


@router.post('/api/companion/heartbeat')
def heartbeat(payload: Heartbeat):
    return growth.heartbeat(**payload.model_dump())


@router.post('/api/companion/pat')
def pat(payload: Pat):
    return growth.pat(payload.token)


@router.post('/api/companion/purchase')
def purchase(payload: Purchase):
    return checked(growth.purchase, payload.item, payload.token, True)


@router.post('/api/companion/purchase/status')
def purchase_status(payload: Purchase):
    return checked(growth.purchase_status, payload.item, payload.token)


@router.post('/api/companion/equip')
def equip(payload: Outfit):
    return checked(growth.equip, payload.slot, payload.item)


@router.post('/api/companion/outfit/restore')
def restore_outfit(payload: RestoreOutfit):
    return checked(growth.restore_outfit, payload.look.outfit(), payload.expected.outfit())


@router.post('/api/companion/collection')
def equip_collection(payload: Collection):
    return checked(growth.equip_collection, payload.collection)


@router.post('/api/companion/preferences')
def preferences(payload: Preference):
    return growth.set_enabled(payload.enabled)


@router.post('/api/companion/style')
def style(payload: Style):
    return checked(growth.set_style, payload.style)


@router.post('/api/companion/gifts/preview')
def preview_gift(payload: Gift):
    return checked(gifts.preview, payload.code)


@router.post('/api/companion/gifts/claim')
def claim_gift(payload: Gift):
    return checked(gifts.claim, payload.code)
