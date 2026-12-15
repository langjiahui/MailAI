"""Reviewed Work IQ documents and local, read-only MailAI implementations.

The upstream Markdown is stored with each install. It is never sent to a model
or interpreted as code. Only pinned digests can select these handlers.
"""

from datetime import date, timedelta
from pathlib import Path
import re

from .. import db, mail_assistant
from ..mail_time import LOCAL_DAY as DAY

REVISION = "1f97b1a2aabf8c8d667a1d3987c0726c0cdc3e86"
ROOT = Path(__file__).resolve().parents[1] / "web/static/assets/workiq"
REPO = "https://github.com/microsoft/work-iq"
TRIAGE = "daily-outlook-triage"
ACTIONS = "action-item-extractor"
STATS = "email-analytics"
CATALOG = {
    TRIAGE: dict(
        title="收件箱优先级",
        description="把紧急请求、明确期限和未读重点排在前面",
        scope="主题、优先级、已读状态和正文节选",
        examples=["今天哪些邮件要优先处理？", "帮我排一下本周邮件的优先级"],
        digest="566e993c3b89cf33c39ed1ea8afd355ea63b611960aece2eac5adb5e634ccf84",
    ),
    ACTIONS: dict(
        title="邮件行动项",
        description="从邮件中提取待办、负责人和截止时间",
        scope="主题和正文节选，不创建待办",
        examples=["提取本周邮件里的行动项", "从上周邮件中提取待办和截止时间"],
        digest="87d62278a1d663053374ed52c6b8ac55265caf4c2e0eff4182666289512a9091",
    ),
    STATS: dict(
        title="收件箱统计",
        description="统计收信量、未读比例、来信高峰和常见发件人",
        scope="收信时间、发件地址和已读状态，不读正文",
        examples=["最近7天谁给我发的邮件最多？", "统计上周的收信量和未读比例"],
        digest="5ec009a09dd60e0028d54180a37926b588df6c2f7f269f84c005a75d8c69f188",
    ),
}
# The bundled copy strips indentation on two blank lines. Also accept the original Git blob.
ORIGINAL_TRIAGE = "7488c74ef4680da1bc96d51e16524a7558acdbc252250518c92fc57231a1830e"


def manifest(name):
    return dict(
        CATALOG[name],
        name=name,
        version=CATALOG[name].get("version", "1.0.0"),
        base="workiq",
        keyword="",
        instructions="",
        source=f"{REPO}/blob/{REVISION}/plugins/workiq-productivity/skills/{name}/SKILL.md",
    )


def identify(digest):
    if digest == ORIGINAL_TRIAGE:
        return TRIAGE
    return next((k for k, entry in CATALOG.items() if entry["digest"] == digest), None)


def package(name, digest):
    if name not in CATALOG or digest != CATALOG[name]["digest"]:
        raise ValueError("推荐技能已变更，请刷新后重试")
    try:
        return (ROOT / (name + ".md")).read_bytes()
    except OSError as exc:
        raise ValueError("未找到推荐技能文件，请检查安装包") from exc


INTENTS = {
    TRIAGE: r"(?:哪些|哪几封|什么)邮件.{0,6}(?:先处理|优先|最紧急|最重要)|(?:优先|先)处理哪些邮件|邮件的?优先级|收件箱分诊",
    ACTIONS: r"(?:提取|列出|整理|汇总|梳理).{0,15}(?:邮件|来信).{0,8}(?:行动项|待办)|(?:邮件|来信).{0,10}(?:提取|列出|整理|汇总|梳理).{0,6}(?:行动项|待办)|提取.{0,8}行动项",
    STATS: r"谁.{0,12}(?:发|寄).{0,8}(?:邮件|来信|信).{0,3}最多|收(?:到|了|到了)?多少封?邮件|收信量|收件量|未读比例|收件箱统计|邮件量趋势",
}


def matches(question, enabled):
    if len(question) > 160 or re.search(
        r"这封|这些|选中|所选|当前这封|这几封|提醒我|标为|创建|新建|归档|写一封|怎么|如何|设置|关闭|停用|安装|卸载|发给|发送|转发|删除|取消",
        question,
    ):
        return []
    # This skill only counts a whole inbox over a period. Leave qualified
    # searches to the mailbox parser so topic and unread filters survive.
    stats = re.sub(r"^(?:请|帮我|统计|看看|查询|一下|我|(?:最近|近)\d+天|过去\d+天|今天|今日|昨天|本周|上周|这周|本月|上月|上个月|这个月|\d{4}-\d{2}-\d{2}|的|收件箱里)+", "", question)
    general_stats = re.fullmatch(
        r"(?:谁(?:给我|向我)?(?:发|寄)的?(?:邮件|来信|信)最多|(?:一共|总共)?收(?:到|了|到了)?多少封?邮件|"
        r"(?:收信量|收件量|未读比例|收件箱统计|邮件量趋势)(?:和未读比例)?)(?:是多少|如何|呢)?[？?。]?", stats
    )
    return [
        s
        for s in enabled
        if s["name"] != STATS or general_stats
        if s["base"] == "workiq" and s["name"] in INTENTS and re.search(INTENTS[s["name"]], question)
    ]


def period(q, name):
    today = date.today()
    q = re.sub(r"\b(?:last|past) (\d+) days\b", r"最近\1天", q, flags=re.I)
    q = re.sub(r"\btoday\b", "今天", q, flags=re.I)
    q = re.sub(r"\byesterday\b", "昨天", q, flags=re.I)
    q = q.replace("上个月", "上月").replace("这个月", "本月").replace("最近一周", "最近7天")
    if re.search(
        r"今年|去年|季度|近[一二三四五六七八九十]+天|近\d+周|\d+月\d+日|前天|上半年|下半年|近\d+个月", q
    ):
        raise ValueError
    bounds = re.findall(
        r"今天|今日|昨天|昨日|本周|这周|上周|上上周|上星期|这个星期|这星期|本月|上月|(?:最近|近|过去)\s*\d+\s*天|\d{4}-\d{2}-\d{2}",
        q,
    )
    if len(bounds) > 1:
        raise ValueError
    when = bounds[0] if bounds else ("今天" if name == TRIAGE else "最近7天")
    if "-" in when:
        day = date.fromisoformat(when)
        return day, day
    if when.endswith("天") and re.search(r"\d", when):
        n = int(re.search(r"\d+", when)[0])
        if not 1 <= n <= 365:
            raise ValueError
        return today - timedelta(days=n - 1), today
    if when in ("今天", "今日", "昨天", "昨日"):
        day = today - timedelta(days=int(when.startswith("昨")))
        return day, day
    if when.endswith("月"):
        end = today.replace(day=1) - timedelta(days=1) if when == "上月" else today
        return end.replace(day=1), end
    monday = today - timedelta(days=today.weekday() + when.count("上") * 7)
    return monday, min(today, monday + timedelta(days=6))


WHERE = f"""status='inbox' AND coalesce(remote_missing,0)=0 AND coalesce(pending_action,'') NOT LIKE 'trash%'
            AND {DAY} BETWEEN ? AND ?"""
URGENT = re.compile(r"紧急|加急|尽快|立刻|马上|阻塞|\b(?:urgent|asap|blocker)\b", re.I)
DUE = re.compile(
    r"(?:今天|今日|明天|明日|后天|(?:本|下)?(?:周|星期)[一二三四五六日天]|\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2})(?:\s*(?:上午|下午|中午|晚上|下班)?\s*\d{1,2}[:：点时]\d{0,2})?(?:下班)?(?:之?前|截止|为止)?"
)
ACTION = re.compile(
    r"(?<![申邀])请(?!勿|不要|忽略|知悉|参考|查收|悉知)|负责|(?<!不)需要|待办|务必|我会|我将|承诺|安排.{0,10}(?:交付|提交)|\b(?:please|will|action item|must)\b",
    re.I,
)
OWNER = re.compile(
    r"负责人[：:]\s*([\u4e00-\u9fff]{2,5}|[A-Za-z]+)(?=，|,|\s|$)"
    r"|(?:请|由)\s*([\u4e00-\u9fff]{2,4}?|[A-Za-z]+)(?=负责|于|在|提交|确认|跟进|完成)"
)


def statistics(c, args, total, unread):
    if not total:
        return "这段时间没有已同步的收件箱邮件。", []
    day, peak = c.execute(
        f"SELECT {DAY} AS day,count(*) AS n FROM emails WHERE {WHERE} GROUP BY day ORDER BY n DESC,day DESC LIMIT 1",
        args,
    ).fetchone()
    rows = c.execute(
        f"""SELECT lower(trim(from_addr)) AS sender,count(*) AS n,max(id) AS sample
                        FROM emails WHERE {WHERE} AND trim(coalesce(from_addr,''))!=''
                        GROUP BY sender ORDER BY n DESC,sender LIMIT 5""",
        args,
    )
    points = [dict(text=f"{sender} · {count} 封", ids=[sample]) for sender, count, sample in rows]
    return (
        f"共收到 {total} 封，未读 {unread} 封（{unread / total:.1%}）。收信最多的一天是 {day}，共 {peak} 封。"
        + ("\n来信最多的发件人（附样例原信）" if points else ""),
        points,
    )


def candidates(row, actions):
    # Ignore quoted history, forwards and completed requests when extracting tasks.
    body = re.split(
        r"(?im)^\s*(?:-{2,}\s*(?:original message|原始邮件|转发)|on .{0,200} wrote:|发件人[：:])",
        row["body"] or "",
        maxsplit=1,
    )[0]
    text = "\n".join(line for line in body.splitlines() if not line.lstrip().startswith(">"))
    sentences = list(
        dict.fromkeys(
            line.strip()
            for line in re.split(r"[。！？；\n]", text)
            if ACTION.search(line) and not re.search(r"已完成|已取消|不需要|无需|请勿|不用再", line)
        )
    )
    subject = row["subject"] or "（无主题）"
    if actions and not sentences and not ACTION.search(subject):
        return []
    items = [prioritize(row, actions, subject, sentence) for sentence in (sentences[:6] or [""])]
    found = [item for item in items if item]
    return found if actions else sorted(found, key=lambda item: -item[0])[:1]


def prioritize(row, actions, subject, sentence):
    evidence = sentence or subject
    deadline = DUE.search(evidence) or DUE.search(subject)
    high = row["priority"] == "高" or URGENT.search(subject + " " + evidence)
    if actions:
        owner = OWNER.search(evidence)
        who = (owner[1] or owner[2]) if owner else "待确认"
        if who in ("协助", "尽快", "及时", "大家", "帮忙", "务必", "各位", "今天", "明天", "按时"):
            who = "待确认"
        due = deadline[0] if deadline else "待确认"
        rank = 3 if high else 2 if deadline else 1
        label = f"P{4 - rank} · {evidence[:145]}｜负责人 {who}｜期限线索 {due}"
    else:
        reasons = [
            label
            for cond, label in (
                (high, "高优先级"),
                (deadline, "时间线索"),
                (sentence, "有请求"),
                (not row["is_read"], "未读"),
            )
            if cond
        ]
        if not reasons:
            return None
        rank = 8 * bool(high) + 4 * bool(deadline) + 2 * bool(sentence) + int(not row["is_read"])
        label = f"{' · '.join(reasons)}｜{subject[:90]}"
        if sentence:
            label += " · " + sentence[:95]
    return rank, dict(text=label, ids=[row["id"]])


def analyze(skill, q):
    from . import skills

    name = skill["name"]
    if identify(skill["digest"]) != name:
        raise ValueError(skills.STALE)
    try:
        start, end = period(q, name)
    except (ValueError, OverflowError):
        return "请指定一个时间范围，例如今天、上周、最近 30 天或 2026-11-30。最近天数支持 1 到 365。", []
    args = (start.isoformat(), end.isoformat())
    span = args[0] if start == end else " 至 ".join(args)
    header = f"「{skill['title']}」{span} · 当前邮箱已同步的收件箱\n"
    with db.conn() as c:
        c.execute("BEGIN")
        skills.check(c, name, skill["digest"])
        total, unread = c.execute(
            f"SELECT count(*),count(*) FILTER (WHERE is_read=0) FROM emails WHERE {WHERE}", args
        ).fetchone()
        if name == STATS:
            result, points = statistics(c, args, total, unread)
            return header + result, points
        rows = c.execute(
            f"""SELECT id,subject,priority,is_read,score,verdict,feedback,reviewed,
                        substr(body_text,1,2400) AS body FROM emails WHERE {WHERE} AND processing_complete=1
                        ORDER BY datetime(date) DESC,id DESC LIMIT 300""",
            args,
        )
        ranked = []
        inspected = 0
        for rec in rows:
            row = dict(rec)
            if mail_assistant.needs_risk_attention(row):
                continue
            inspected += 1
            ranked.extend(candidates(row, name == ACTIONS))
    ranked.sort(key=lambda pair: -pair[0])
    points = [p for _, p in ranked[:12]]
    summary = f"共 {total} 封，检查了 {inspected} 封。"
    if total > inspected:
        summary += "最多检查最近 300 封，跳过待处理和风险邮件。"
    if not points:
        summary += "未发现明确的" + ("行动项。" if name == ACTIONS else "优先事项。")
    elif name == ACTIONS:
        summary += "以下为行动项线索，请核对原信。未创建待办。"
    if len(ranked) > len(points):
        summary += f"显示优先级最高的 {len(points)} 项。"
    return header + summary, points
