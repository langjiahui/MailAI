"""Local evidence for collection watches with an explicit file checklist."""

import re
import unicodedata


def _normalize(value):
    return unicodedata.normalize("NFKC", value).strip()


def checklist(names):
    invalid = "每项材料请输入不超过 80 个字符的文件名，最多 12 项"
    if not isinstance(names, list) or len(names) > 12:
        raise ValueError(invalid)
    unique = {}
    for raw in names:
        name = _normalize(raw) if isinstance(raw, str) else ""
        if (not name or len(name) > 80 or not name.isprintable() or
                re.search(r"[/\\,;、]", name) or not any(c.isalnum() for c in name)):
            raise ValueError(invalid)
        unique.setdefault(name.casefold(), name)
    return list(unique.values())


def sources(result):
    # Checklist watches keep the individual messages for incremental rereads.
    return result.get("submissions", result.get("rows", []))


_UNCERTAIN = re.compile(
    r"作废|取消|撤回|示例|样例|模板|草稿|空白|未签|无效|错误|参考版|"
    r"(?:^|[\W_])(?:draft|example|sample|template|void|cancelled|invalid|unsigned)(?:$|[\W_])"
)


_DECORATION = re.compile(r"(?:v?\d+(?:\.\d+)*|final|终版|定稿|正式版|盖章版|签字版)")
_REVISION = re.compile(
    r"旧版|老版|作废|失效|撤回|补交|补发|重发|替换|修订|更正|以.{0,16}为准|"
    r"\b(?:obsolete|superseded|replaced|revised|resubmitted|correction|outdated)\b", re.I
)


def _match(filename, names, sender):
    """One readable file may prove one item. Never infer evidence from a substring."""
    filename = _normalize(filename).casefold()
    if not filename or not filename.isprintable() or re.search(r"[/\\]", filename) or _UNCERTAIN.search(filename):
        return None
    stem, _, suffix = filename.rpartition(".")
    if not stem or not suffix:
        stem = filename
    matches = []
    for name in names:
        label = name.casefold()
        if label in (filename, stem):
            matches.append(name)
            continue
        # Only allow recognisable date/version or sender qualifiers, not e.g.
        # "合同_说明", "not_a_contract" or two requested names in the same file.
        match = re.search(r"(?:^|[\s_()\[\]-])" + re.escape(label) + r"(?:$|[\s_()\[\]-])", stem)
        if match:
            extras = re.split(r"[\s_()\[\]-]+", stem[:match.start()] + " " + stem[match.end():])
            if all(not part or part in sender or _DECORATION.fullmatch(part) for part in extras):
                matches.append(name)
    return matches[0] if len(matches) == 1 else None


def _sender(address, mails, names, partial, outside):
    found = {}
    digests = {}
    fingerprints = {}
    revision = False
    review = partial or not address
    pending = False
    extra_files = False
    # Messages arrive newest first. A follow-up without files does not replace evidence.
    for mail in mails:
        review |= mail["state"] == "review"
        # Even a separate withdrawal or correction can invalidate an earlier submission.
        if _REVISION.search(mail.get("subject") or "") or _REVISION.search(mail.get("excerpt") or ""):
            revision = True
        for file in mail["files"]:
            if _REVISION.search(file["name"].replace("_", " ")):
                revision = True
                continue
            if file["state"] == "pending":
                pending = True
                continue
            if file["state"] != "read":
                review = True
                continue
            sender = (address.split("@", 1)[0], _normalize(mail["name"]).casefold())
            name = _match(file["name"], names, sender)
            if not name:
                extra_files = True
                normalized = _normalize(file["name"]).casefold()
                if any(label.casefold() in normalized for label in names):
                    review = True
                continue
            digest = file.get("digest")
            if name in found:
                if not digest or fingerprints[name] != digest:
                    revision = True
                continue
            if digest and digest in digests:
                # Identical bytes submitted under multiple labels need human review.
                review = True
                continue
            if digest:
                digests[digest] = name
            fingerprints[name] = digest
            found[name] = dict(name=name, state="received", email_id=mail["email_id"],
                               index=file["index"], filename=file["name"])
    missing = [name for name in names if name not in found]
    if pending:
        state = "pending"
    elif review or revision or (mails and not found) or (missing and extra_files):
        state = "review"
    elif outside:
        state = "unmatched"
    elif not mails:
        state = "missing"
    else:
        state = "incomplete" if missing else "received"
    unresolved = state if state in ("review", "pending") else "missing"
    row = dict(address=address, state=state, versions=len(mails), files=[],
               materials=[found.get(name) or dict(name=name, state=unresolved) for name in names],
               missing_materials=missing if state in ("missing", "incomplete") else [],
               source_ids=list(dict.fromkeys(f["email_id"] for f in found.values())))
    if revision:
        row["review_reason"] = "revision"
    if mails:
        first = next((m for m in mails if m["email_id"] in row["source_ids"]), mails[0])
        row.update({k: first[k] for k in ("email_id", "date", "subject", "name")})
    return row


def summarize(submissions, spec, partial, processing):
    by_sender = {}
    for mail in submissions:
        by_sender.setdefault(mail["address"], []).append(mail)
    roster = spec["roster"]
    for addr in roster:
        by_sender.setdefault(addr, [])
    return [_sender(addr, mails, spec["materials"], partial or addr in processing, bool(roster) and addr not in roster)
            for addr, mails in by_sender.items()]


def report_rows(result):
    """Only matched files from completed senders may enter a report."""
    received = [r for r in result["rows"] if r["state"] == "received"]
    if "submissions" not in result:
        return received
    messages = {m["email_id"]: m for m in result["submissions"]}
    expanded = []
    for row in received:
        for eid in row["source_ids"]:
            indices = {item["index"] for item in row["materials"] if item.get("email_id") == eid}
            mail = messages[eid]
            expanded.append(dict(mail, files=[f for f in mail["files"] if f["index"] in indices]))
    return expanded
