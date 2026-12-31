from typing import Any, Literal
"""接口请求模型（Pydantic）。从 server.py 集中拆分，供各路由模块复用。"""
from pydantic import BaseModel, Field, ValidationInfo, field_validator


class MailLoginRequest(BaseModel):
    host: str
    port: int = Field(993, ge=1, le=65535, strict=True)
    user: str
    password: str = Field(min_length=1, repr=False)
    ssl: bool = True
    verify_ssl: bool = True
    smtp_host: str
    smtp_port: int = Field(465, ge=1, le=65535, strict=True)
    smtp_ssl: bool = True
    smtp_starttls: bool = False
    smtp_verify_ssl: bool = True
    defer_initialization: bool = False
    allow_session_fallback: bool = True

    @field_validator("smtp_starttls")
    @classmethod
    def validate_transport(cls, value: bool, info: ValidationInfo) -> bool:
        # Field-level validation keeps the password out of FastAPI's 422 detail.
        if value and info.data.get("smtp_ssl", True):
            raise ValueError("SMTP 不能同时使用 SSL 和 STARTTLS，请选择一种加密方式。")
        return value

    @field_validator("host", "smtp_host", "user")
    @classmethod
    def validate_address(cls, value: str, info: ValidationInfo) -> str:
        value = value.strip()
        if not value or any(ch in value for ch in "\r\n\0"):
            raise ValueError("请填写有效的邮箱账号和服务器地址。")
        if info.field_name != "user" and (any(ch.isspace() for ch in value) or
                                           any(ch in value for ch in "/@?#\\")):
            raise ValueError("请只填写服务器主机名或 IP 地址。")
        return value


class AccountSwitchRequest(BaseModel):
    account_id: str


class MailAccountUpdateRequest(MailLoginRequest):
    account_id: str


class MailLogoutRequest(BaseModel):
    clear_history: bool = False
    account_id: str = ""


class FolderRequest(BaseModel):
    name: str


class ShareStorageConfigRequest(BaseModel):
    bucket: str
    region: str
    secret_id: str
    secret_key: str = ""


class BulkMailRequest(BaseModel):
    ids: list[int] = Field(default_factory=list)
    action: str
    value: bool | None = None
    target: str = ""


class TrashPurgeRequest(BaseModel):
    ids: list[int] = Field(default_factory=list, max_length=10000)
    empty: bool = False
    token: str = ""
    confirmed: bool = False


class SentTrashRequest(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=100)


class AllowlistRequest(BaseModel):
    domain: str
    kind: str = "domain"
    enabled: bool = True
    note: str = ""


class RuleCategoryRequest(BaseModel):
    enabled: bool = True
    sensitivity: str = "balanced"


class ComposeAssistRequest(BaseModel):
    operation: str
    inline_reply: bool = False
    source_email_id: int | None = Field(None, gt=0)
    use_work_preferences: bool = False
    subject: str = ""
    body_text: str = ""
    original_text: str = ""
    user_instruction: str = ""
    recipients: str = ""
    recipient_fields: dict[str, str] | None = None
    automatic_tone: bool = False
    automatic_length: bool = False
    attachment_names: list[str] = Field(default_factory=list)
    tone: str = "正式"
    length: str = "适中"
    has_signature: bool = False


class ContactTagChanges(BaseModel):
    create: list[str] = Field(default_factory=list, max_length=300)
    rename: list[tuple[str, str]] = Field(default_factory=list, max_length=300)
    add: list[str] = Field(default_factory=list, max_length=300)
    remove: list[str] = Field(default_factory=list, max_length=300)


class ContactRequest(BaseModel):
    email: str
    name: str = ""
    company: str = ""
    note: str = ""
    favorite: bool = False
    group_name: str = ''
    profile: dict | None = None
    directory_revision: str | None = None
    comm_profile: dict | None = None
    tag_changes: ContactTagChanges | None = None


class ContactPendingRequest(ContactRequest):
    update_policy: str = 'create'
    expected_revision: str | None = None


class ContactFavoriteRequest(BaseModel):
    email: str
    favorite: bool = True


class SignatureRequest(BaseModel):
    id: str = ""
    name: str = "我的签名"
    html: str = ""
    profile: dict = Field(default_factory=dict)
    make_default: bool = False


class SignatureGenerateRequest(BaseModel):
    profile: dict = Field(default_factory=dict)
    style: str = "专业简洁"


class CollectionRef(BaseModel):
    task_id: str = Field(pattern=r'^[a-f0-9]{32}$')
    revision: int = Field(ge=1, strict=True)
    address: str = Field(min_length=1, max_length=512)
    account_id: str


class MailPreflightRequest(BaseModel):
    collection_ref: CollectionRef | None = None
    attachment_digests: list[str] = Field(default_factory=list)
    to_addr: str = ""
    cc_addr: str = ""
    bcc_addr: str = ""
    subject: str = ""
    body_text: str = ""
    attachment_count: int = 0
    attachment_names: list[str] = Field(default_factory=list)
    mode: str = "compose"
    reply_to_email_id: int | None = None
    original_text: str = ""
    allow_empty_recipients: bool = False


class TodoUpdateRequest(BaseModel):
    title: str | None = None
    deadline: str | None = None
    stage: str | None = None
    kind: str | None = None
    remind_at: str | None = None
    recurrence: str | None = None


class TodoCreateRequest(BaseModel):
    title: str
    deadline: str | None = None
    stage: str = "active"
    kind: str = "execution"
    remind_at: str | None = None
    recurrence: str = ""


class TodoSnoozeRequest(BaseModel):
    preset: Literal["tomorrow", "next_monday", "plus_3d"] | None = None
    deadline: str | None = None
    remind_at: str | None = None


class TodoBulkSnoozeRequest(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)
    preset: Literal["tomorrow", "next_monday", "plus_3d"] | None = None
    deadline: str | None = None
    remind_at: str | None = None


class TodoBulkStatusRequest(BaseModel):
    ids: list[int] = Field(default_factory=list)
    status: str = "done"


class TodoGroupReminderRequest(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)
    remind_at: str = Field(max_length=40)


class VisionServiceRequest(BaseModel):
    provider: str
    base_url: str
    api_key: str = ""
    verify_ssl: bool = True
    use_saved: bool = False


class ModelConfigRequest(BaseModel):
    provider: str = "custom"
    extra_params: dict | None = None
    multimodal_enabled: bool = True
    document_input_mode: Literal["auto", "text", "native_pdf"] = "auto"
    base_url: str = ""
    model: str = ""
    multimodal_model: str = ""
    vision_service: VisionServiceRequest | None = None
    api_key: str = ""
    verify_ssl: bool = True


class DraftRequest(BaseModel):
    collection_ref: CollectionRef | None = None
    writing_sample: Any = None
    expected_revision: int | None = Field(default=None, ge=1)
    send_at: str = ''
    followup_days: int = Field(default=0,ge=0,le=90)
    followup_at: str = ''
    source_draft_email_id: int | None = None
    id: int | None = None
    to_addr: str = ""
    cc_addr: str = ""
    bcc_addr: str = ""
    subject: str = ""
    body_html: str = ""
    attachments: list[dict] = Field(default_factory=list)
    reply_to_email_id: int | None = None
    mode: str = "compose"
    in_reply_to: str = ""
    references: str = ""


class SendMailRequest(DraftRequest):
    in_reply_to: str = ""
    references: str = ""
    preflight_confirmed: bool = False


class QueuedMailRequest(SendMailRequest):
    request_token: str


class AssistantImage(BaseModel):
    data_url: str = Field(max_length=7 * 1024 * 1024)


class AssistantAttachmentRef(BaseModel):
    email_id: int = Field(ge=1)
    index: int = Field(ge=0)
    digest: str = Field(pattern=r'^[a-f0-9]{64}$')


class DocumentReplyPlanRequest(BaseModel):
    email_id: int = Field(ge=1)
    index: int = Field(ge=0)
    instruction: str = Field(default="", max_length=1000)
    row_choice: int | None = Field(default=None, ge=1, le=1000)


class DocumentReplyPrepareRequest(DocumentReplyPlanRequest):
    digest: str = Field(pattern=r'^[a-f0-9]{64}$')
    plan_token: str
    fields: list[dict] = Field(min_length=1, max_length=25)


class DocumentReplyValuesRequest(DocumentReplyPrepareRequest):
    text: str = Field(min_length=1, max_length=3000)


class AssistantMailContext(BaseModel):
    email_id: int = Field(ge=1)
    pinned: bool = False
    excluded: list[int] = Field(default_factory=list, max_length=200)


class AssistantMailQuote(BaseModel):
    email_id: int = Field(ge=1, le=2**63 - 1, strict=True)
    text: str = Field(min_length=1, max_length=2000, pattern=r'\S')


class AssistantSkillRef(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    digest: str = Field(pattern=r"^[0-9a-f]{64}$")


class AssistantTaskRef(BaseModel):
    id: str = Field(pattern=r"^[a-f0-9]{32}$")
    revision: int = Field(ge=1)


class AssistantLibraryRef(BaseModel):
    source: Literal['item', 'message']
    id: int = Field(gt=0, lt=2**63)


class AssistantRequest(BaseModel):
    library_refs: list[AssistantLibraryRef] = Field(default_factory=list, max_length=6)
    run_id: str = Field(default="", pattern=r"^[a-zA-Z0-9_-]{16,64}$")
    report_message_id: int | None = Field(default=None, ge=1, le=2**63 - 1)
    task_ref: AssistantTaskRef | None = None
    skill_ref: AssistantSkillRef | None = None
    skill_only: bool = False
    question: str = Field(max_length=12000)
    history: list[dict] = Field(default_factory=list)
    conversation_id: int | None = None
    email_ids: list[int] | None = None
    open_email_id: int | None = Field(default=None, ge=1)
    scope_label: str = ''
    include_mail_attachments: bool = True
    mail_context: AssistantMailContext | None = None
    mail_quote: AssistantMailQuote | None = None
    alert_context: bool = False
    search_mode: bool = False
    search_run_id: str = Field(default='',max_length=64)
    search_action: str = Field(default='',max_length=32)
    search_value: str = Field(default='',max_length=250)
    images: list[AssistantImage] = Field(default_factory=list, max_length=24)
    attachments: list[AssistantAttachmentRef] = Field(default_factory=list, max_length=24)


class PreferencesRequest(BaseModel):
    notifications: str = 'all'
    muted_threads: list[str] = Field(default_factory=list)
    semantic_enabled: bool = False


class CleanupPreviewRequest(BaseModel):
    offset: int = Field(default=0, ge=0, le=10000000)
    folder: str
    before_date: str
    include_favorites: bool = False


class CleanupExecuteRequest(BaseModel):
    token: str
    confirmation: str
    acknowledge: bool = False


class CleanupAutomationRequest(BaseModel):
    enabled: bool
    folder: str = Field(default='INBOX', min_length=1, max_length=1024)
    days: int = 90
    interval_days: int = 1
    confirmation: str = ''
    acknowledge: bool = False


class PortableExportRequest(BaseModel):
    include_raw: bool = True
    password: str = Field(default="", max_length=1024)
    since: str = Field(default="", max_length=40)
    until: str = Field(default="", max_length=40)


class PortableImportRequest(BaseModel):
    since: str = Field(default="", max_length=40)
    until: str = Field(default="", max_length=40)
    import_token: str = Field(min_length=32, max_length=32)
    password: str = Field(default="", max_length=1024)


class ContactGroupRequest(BaseModel):
    name: str
    previous: str | None = None


class ContactGroupMembersRequest(BaseModel):
    name: str
    emails: list[str] = Field(min_length=1, max_length=300)
    remove: bool = False
