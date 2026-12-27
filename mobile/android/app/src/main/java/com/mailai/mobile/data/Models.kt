package com.mailai.mobile.data

import java.util.UUID

enum class Security {
    TLS,
    STARTTLS,
}

data class Server(
    val host: String = "",
    val port: Int = 993,
    val security: Security = Security.TLS,
)

data class Account(
    val id: String = UUID.randomUUID().toString(),
    val email: String,
    val name: String = "",
    val username: String = email,
    val imap: Server,
    val smtp: Server,
)

data class Attachment(
    val part: String,
    val name: String,
    val type: String,
    val size: Long = -1,
    val local: String = "",
    val contentId: String = "",
    val sha256: String = "",
)

data class MailItem(
    val key: String,
    val folder: String,
    val validity: Long,
    val uid: Long,
    val sender: String,
    val replyTo: String,
    val recipients: String,
    val subject: String,
    val date: Long,
    val unread: Boolean,
    val body: String? = null,
    val attachments: List<Attachment> = emptyList(),
    val messageId: String = "",
    val html: String? = null,
    val cc: String = "",
    val contentVersion: Int = 1,
    val starred: Boolean = false,
    val references: List<String> = emptyList(),
    val automatic: Boolean = false,
)

/** Folder UID keys are meaningful only inside the originating account. */
data class AccountMail(val account: Account, val mail: MailItem) {
    val key: String get() = account.id + ":" + mail.key
}

enum class SendState {
    DRAFT,
    CONNECTING,
    TRANSMITTING,
    FAILED,
    UNCERTAIN,
    SENT,
}

data class Draft(
    val id: String = UUID.randomUUID().toString(),
    val to: String = "",
    val subject: String = "",
    val body: String = "",
    val attachments: List<Attachment> = emptyList(),
    val state: SendState = SendState.DRAFT,
    val messageId: String = "<${UUID.randomUUID()}@mailai.local>",
    val replyId: String = "",
    val updated: Long = System.currentTimeMillis(),
    val cc: String = "",
    val bcc: String = "",
    val styles: List<BodyStyle> = emptyList(),
    val accepted: List<String> = emptyList(),
    val rejected: List<String> = emptyList(),
    val unknown: List<String> = emptyList(),
    val sentCopyStored: Boolean = false,
    val sentCopyPending: Boolean = false,
    val version: Long = 0,
    val followTaskId: String = "",
    val followPerson: String = "",
)

const val MAX_ATTACHMENT_BYTES = 25L * 1024 * 1024
const val MAX_TEXT_BYTES = 2 * 1024 * 1024

internal data class SyncPage(
    val validity: Long,
    val items: List<MailItem>,
    val latest: Boolean = false,
    val advance: Boolean = true,
    val fromUid: Long = 0,
)
