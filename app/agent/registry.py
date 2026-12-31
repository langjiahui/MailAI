"""Tool declarations. UI changes stay on the explicit local command path."""

from typing import Any

TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "search_emails",
            "description": "按结构化条件检索当前账号，按时间从新到旧返回。查发给某人的邮件用 mailbox=sent 和 recipient。email_id 可读原信和附件，record_id 仅供本地记录工具使用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "offset": {"type": "integer", "minimum": 0, "description": "跳过前几封，按需翻页"},
                    "sender": {"type": "string", "description": "发件人姓名或邮箱"},
                    "recipient": {"type": "string", "description": "收件人姓名或邮箱"},
                    "correspondent": {"type": "string", "description": "往来联系人（含收件与发件）"},
                    "subject": {"type": "string", "description": "主题关键词"},
                    "filename": {"type": "string", "description": "附件文件名关键词"},
                    "after": {"type": "string", "description": "开始日期 YYYY-MM-DD（含当天）"},
                    "before": {"type": "string", "description": "结束日期 YYYY-MM-DD（含当天）"},
                    "mailbox": {
                        "type": "string",
                        "enum": ["all", "inbox", "sent", "drafts", "trash", "spam", "quarantine"],
                    },
                    "unread": {"type": "boolean", "description": "仅看未读"},
                    "has_attachment": {"type": "boolean", "description": "仅看带附件"},
                    "keywords": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "正文或主题内容关键词，最多6个",
                    },
                    "limit": {"type": "integer", "description": "返回数量上限（1-20，默认12）"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "aggregate_emails",
            "description": "对当前账号已同步邮件执行本地精确SQL统计或分组排行（总数、按发件人、按日期、按分类）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "group_by": {
                        "type": "string",
                        "enum": ["total", "sender", "date", "category"],
                        "description": "聚合维度",
                    },
                    "mailbox": {
                        "type": "string",
                        "enum": ["all", "inbox", "sent", "drafts", "trash", "spam", "quarantine"],
                    },
                    "after": {"type": "string", "description": "开始日期 YYYY-MM-DD"},
                    "before": {"type": "string", "description": "结束日期 YYYY-MM-DD"},
                    "unread": {"type": "boolean"},
                    "has_attachment": {"type": "boolean"},
                },
                "required": ["group_by"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_email",
            "description": "读取指定 email_id 的完整邮件头、附件列表及正文片段（不可信数据）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "email_id": {"type": "integer", "description": "邮件 ID"},
                },
                "required": ["email_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_thread",
            "description": "读取指定 email_id 所属完整往来会话脉络（不含当前信，最多10封）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "email_id": {"type": "integer", "description": "会话中任意一封邮件的 ID"},
                },
                "required": ["email_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_attachment",
            "description": "读取指定邮件的本地附件内容。支持 Excel/CSV（传 query/filters/group_by/sort_by 全表精确筛行与分组求和）、长 PDF（传 query 扫描最多 300 页并按页召回）、Word(.docx 保留表格行列、批注与修订)、PPT(.pptx 按页与表格检索)、OFD 电子发票、嵌套 .eml 邮件及单层 .zip 压缩包。",
            "parameters": {
                "type": "object",
                "properties": {
                    "email_id": {"type": "integer", "description": "邮件 ID"},
                    "offset": {"type": "integer", "minimum": 0, "description": "阅读长文本附件下一段的字符位置"},
                    "attachment_index": {
                        "type": "integer",
                        "description": "附件序号（从 0 开始，见 read_email 返回的 attachments）",
                    },
                    "query": {
                        "type": "string",
                        "description": "可选，在表格、PDF、Word、PPT、OFD、EML 或 ZIP 中按关键词全量检索（多个词可用空格或逗号分隔）",
                    },
                    "sheet": {
                        "type": "string",
                        "description": "可选，仅筛选名称包含该词的工作表（仅表格附件有效）",
                    },
                    "row_offset": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "可选，表格命中行较多时的行翻页偏移",
                    },
                    "page_offset": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "可选，长 PDF 命中页较多时的翻页偏移",
                    },
                    "filters": {
                        "type": "array",
                        "items": {"type": "object"},
                        "description": "可选，表格结构化条件数组，如 [{\"column\":\"合计\",\"op\":\"gt\",\"value\":3000}]，op 支持 eq/neq/gt/gte/lt/lte/contains/not_contains/between",
                    },
                    "group_by": {
                        "type": "string",
                        "description": "可选，表格按指定列名分组统计行数与各数值列精确求和",
                    },
                    "sort_by": {
                        "type": "object",
                        "description": "可选，排序规则 {\"column\":\"合计\",\"order\":\"desc\"}",
                    },
                    "include_comments_revisions": {
                        "type": "boolean",
                        "description": "可选，读取 Word(.docx) 时是否提取批注与修订记录（默认 true）",
                    },
                },
                "required": ["email_id", "attachment_index"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_todos",
            "description": "查询当前账号已保存的待办事项。",
            "parameters": {
                "type": "object",
                "properties": {
                    "status": {"type": "string", "enum": ["open", "done", "all"], "description": "默认 open"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "lookup_contact",
            "description": "在当前账号通讯录和近期邮件头中查找联系人姓名与邮箱地址。",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "姓名、部门或邮箱片段"},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "project_to_list",
            "description": "将本次找到的相关邮件或筛选条件同步展示到左侧邮件列表，方便用户直接浏览。",
            "parameters": {
                "type": "object",
                "properties": {
                    "email_ids": {
                        "type": "array",
                        "items": {"type": "integer"},
                        "description": "要展示在列表中的邮件 ID 列表",
                    },
                    "correspondent": {"type": "string"},
                    "sender": {"type": "string"},
                    "subject": {"type": "string"},
                    "after": {"type": "string"},
                    "before": {"type": "string"},
                    "mailbox": {"type": "string", "enum": ["all", "inbox"]},
                    "unread": {"type": "boolean"},
                    "has_attachment": {"type": "boolean"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_reply_draft",
            "description": "生成一封待用户审阅的邮件草稿预览卡（绝不自动发送）。适合起草回复、催交提醒或汇总邮件。",
            "parameters": {
                "type": "object",
                "properties": {
                    "to_addr": {"type": "string", "description": "收件人邮箱（多个用逗号分隔）"},
                    "cc_addr": {"type": "string", "description": "抄送邮箱（可选）"},
                    "subject": {"type": "string", "description": "邮件主题"},
                    "body_text": {"type": "string", "description": "邮件正文"},
                    "reply_to_email_id": {
                        "type": "integer",
                        "description": "若为回复某封邮件，填原邮件 ID（可选）",
                    },
                },
                "required": ["subject", "body_text"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_mail_actions",
            "description": "生成可勾选的批量邮件整理确认卡（绝不自动执行），用户确认后执行。支持 mark_read（标已读）、archive_batch（标记已处理并已读）、create_todo（创建待办）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "enum": ["mark_read", "archive_batch", "create_todo"]},
                    "email_ids": {
                        "type": "array",
                        "items": {"type": "integer"},
                        "description": "涉及的邮件 ID 列表",
                    },
                    "title": {"type": "string", "description": "当 action=create_todo 时的待办标题"},
                    "deadline": {
                        "type": "string",
                        "description": "当 action=create_todo 时的截止日期 YYYY-MM-DD（可选）",
                    },
                },
                "required": ["action", "email_ids"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_triage_rule",
            "description": "生成一条自动分流规则确认卡（绝不自动启用），用户确认后生效。",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "规则名称"},
                    "sender_contains": {"type": "string", "description": "发件人包含的关键词（可选）"},
                    "subject_contains": {"type": "string", "description": "主题包含的关键词（可选）"},
                    "mark_read": {"type": "boolean", "description": "自动标为已读"},
                    "handle_state": {
                        "type": "string",
                        "enum": ["", "done", "later", "reply"],
                        "description": "自动设置处理状态",
                    },
                },
                "required": ["name"],
            },
        },
    },
]

_TOOL_LABELS = {
    "read_skill_resource": ("读取技能资料", "Reading skill resources"),
    "run_skill_script": ("运行技能脚本", "Running skill script"),
    "prepare_report": ("整理报告", "Preparing report"),
    "search_emails": ("检索相关邮件", "Searching emails"),
    "aggregate_emails": ("执行精确统计", "Aggregating mail counts"),
    "read_email": ("阅读邮件正文", "Reading email"),
    "read_thread": ("梳理往来会话", "Reading thread"),
    "read_attachment": ("读取附件内容", "Reading attachment"),
    "list_todos": ("查看待办清单", "Checking to-dos"),
    "lookup_contact": ("查询联系人", "Looking up contacts"),
    "project_to_list": ("同步左侧邮件列表", "Updating mail list"),
    "propose_reply_draft": ("起草邮件草案", "Drafting email proposal"),
    "propose_mail_actions": ("准备批量整理方案", "Preparing batch actions"),
    "propose_triage_rule": ("起草自动分流规则", "Drafting triage rule"),
}


def register(name, labels, description, properties, required=()):
    _TOOL_LABELS[name] = labels
    TOOLS.append(
        {
            "type": "function",
            "function": {
                "name": name,
                "description": description,
                "parameters": {"type": "object", "properties": properties, "required": list(required)},
            },
        }
    )


register(
    "read_sent_attachment",
    ("读取本地发件附件", "Reading a local sent attachment"),
    "仅限 search_emails 返回的 kind=sent 本地发件附件。使用 record_id 和附件 index，不可用作 email_id。表格附件可传 query 全表检索。",
    {"record_id": {"type": "integer"}, "attachment_index": {"type": "integer", "minimum": 0},
     "offset": {"type": "integer", "minimum": 0},
     "query": {"type": "string"}, "sheet": {"type": "string"},
     "row_offset": {"type": "integer", "minimum": 0}},
    ("record_id", "attachment_index"),
)
register(
    "query_spreadsheets",
    ("检索表格明细", "Querying spreadsheet rows"),
    "跨一封或多封邮件（最多 12 封，自动穿透单层 ZIP 压缩包）在 Excel/CSV 附件中按关键词、结构化条件（filters）或分组聚合（group_by/sort_by）全表精准查数，自动识别多级表头、纵向合并单元格和日期格式，并返回真实行号与本地精确数值列求和。",
    {
        "email_ids": {
            "type": "array",
            "items": {"type": "integer"},
            "description": "要扫描的邮件 ID 列表（1-12 封）",
        },
        "queries": {
            "type": "array",
            "items": {"type": "string"},
            "description": "可选，检索关键词列表（如姓名、工号、项目号，最多 6 个；可与 filters/group_by 单独或组合使用）",
        },
        "filters": {
            "type": "array",
            "items": {"type": "object"},
            "description": "可选，结构化过滤条件数组，如 [{\"column\":\"合计\",\"op\":\"gt\",\"value\":3000}]",
        },
        "group_by": {
            "type": "string",
            "description": "可选，按指定列名分组统计行数与数值列求和",
        },
        "sort_by": {
            "type": "object",
            "description": "可选，排序规则 {\"column\":\"合计\",\"order\":\"desc\"}",
        },
        "match_mode": {
            "type": "string",
            "enum": ["any", "all"],
            "description": "any 命中任一词（默认，适合姓名+工号），all 同时命中所有词",
        },
        "filename": {
            "type": "string",
            "description": "可选，仅扫描附件文件名包含该词的表格或压缩包",
        },
    },
    ("email_ids",),
)
register(
    "diff_spreadsheets",
    ("比对表格差异", "Comparing spreadsheets"),
    "按主键列（可指定或自动识别）精确比对两份 Excel/CSV 表格附件的新增行、删除行、单元格变动及数值列差额，适合对比不同版本报价单或不同月份明细表。",
    {
        "base_email_id": {"type": "integer", "description": "基准（旧版）邮件 ID"},
        "base_attachment_index": {"type": "integer", "minimum": 0, "description": "基准邮件中的附件序号"},
        "target_email_id": {"type": "integer", "description": "目标（新版）邮件 ID"},
        "target_attachment_index": {"type": "integer", "minimum": 0, "description": "目标邮件中的附件序号"},
        "key_columns": {
            "type": "array",
            "items": {"type": "string"},
            "description": "可选，用于对齐行的主键列名列表（如 [\"工号\",\"项目编号\"]）；省略时自动识别",
        },
        "sheet": {"type": "string", "description": "可选，仅比对名称包含该词的工作表"},
    },
    ("base_email_id", "base_attachment_index", "target_email_id", "target_attachment_index"),
)
register(
    "search_attachments",
    ("穿透检索附件全文", "Searching attachment contents"),
    "跨当前账号已同步邮件的附件全文索引（含 Excel 全表、长 PDF、Word 表格/批注、PPT、OFD 发票、嵌套 EML 与 ZIP）直接搜索关键词。当关键词只出现在附件内部而不在邮件主题/正文时优先使用。",
    {
        "query": {"type": "string", "description": "要在附件全文中检索的关键词（如项目编号、姓名、条款词、发票号）"},
        "filename": {"type": "string", "description": "可选，限定附件文件名关键词"},
        "after": {"type": "string", "description": "可选，邮件开始日期 YYYY-MM-DD"},
        "before": {"type": "string", "description": "可选，邮件结束日期 YYYY-MM-DD"},
        "limit": {"type": "integer", "minimum": 1, "maximum": 20, "description": "返回数量上限（默认 12）"},
    },
    ("query",),
)
register(
    "read_local",
    ("核对本地发件和草稿", "Checking local sent mail and drafts"),
    "读取 search_emails 返回的本地发件或草稿。record_id 与 email_id 独立，不能作为邮件引用或操作目标。",
    {"kind": {"type": "string", "enum": ["draft", "sent"]}, "record_id": {"type": "integer"}},
    ("kind", "record_id"),
)
register(
    "timeline",
    ("核对日程冲突", "Checking calendar conflicts"),
    "查询日程、冲突和发件跟进。",
    {"days": {"type": "integer", "minimum": 1, "maximum": 90}},
)
register("followups", ("查看发件跟进", "Checking follow-ups"), "查看发件跟进、回信和到期状态。", {})
register(
    "semantic_search",
    ("搜索相关内容", "Searching related content"),
    "本地语义查找相关邮件，不能用于精确统计。",
    {"query": {"type": "string"}},
    ("query",),
)
register(
    "task_progress",
    ("查看持续任务进度", "Checking ongoing tasks"),
    "核对用户明确询问的持续任务、材料收集或催交进度。只提供当前账号的汇总，不提供名单。未找到不代表未提交。",
    {"keyword": {"type": "string", "description": "任务主题关键词，可省略"}},
)
REGISTRY = {t["function"]["name"]: t for t in TOOLS}
FILE_TOOLS = frozenset({
    "read_attachment", "read_sent_attachment", "query_spreadsheets", "diff_spreadsheets", "search_attachments",
})


def source_ids(args):
    """Only call after validating the tool schema. Local record IDs are a separate namespace."""
    keys = ("email_id", "reply_to_email_id", "base_email_id", "target_email_id")
    return set(args.get("email_ids", ())).union(args[k] for k in keys if k in args)


ACCOUNT_ONLY = {
    "task_progress",
    "lookup_contact",
    "read_local",
    "read_sent_attachment",
    "timeline",
    "followups",
    "semantic_search",
    "propose_triage_rule",
}


def tools_for(scope, *, progress=False):
    return [
        t
        for n, t in REGISTRY.items()
        if (scope is None or n not in ACCOUNT_ONLY) and (n != "task_progress" or progress)
    ]


def valid(name, args):
    schema = REGISTRY[name]["function"]["parameters"]
    if not isinstance(args, dict) or any(k not in args for k in schema.get("required", [])):
        return False
    types = {"string": str, "integer": int, "boolean": bool, "array": list, "object": dict}
    for key, value in args.items():
        spec = schema["properties"].get(key)
        if not spec or type(value) is not types[spec["type"]]:
            return False
        if type(value) is int and not spec.get(
            "minimum", 0 if key in ("attachment_index", "base_attachment_index", "target_attachment_index") else 1
        ) <= value <= spec.get("maximum", 2**63 - 1):
            return False
        if "enum" in spec and value not in spec["enum"]:
            return False
        if isinstance(value, list) and (
            len(value) > 100
            or any(
                type(x) is not types[spec["items"]["type"]] or (type(x) is int and not 1 <= x <= 2**63 - 1)
                for x in value
            )
        ):
            return False
    return True
