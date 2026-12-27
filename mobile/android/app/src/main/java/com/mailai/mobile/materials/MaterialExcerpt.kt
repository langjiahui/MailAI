package com.mailai.mobile.materials

import java.io.File
import java.nio.ByteBuffer

/** Local-only. Nothing is returned to the assistant until the user accepts the exact preview. */
internal object MaterialExcerpt {
    const val maxLength = 4000
    const val maxTextBytes = 512 * 1024
    private val code = Regex("(?i)(?:验证码|动态口令|动态码|安全码|一次性密码|verification code|one.time (?:code|password)|OTP|2FA)")
    private val digits = Regex("""(?<![0-9])(?:[0-9][ -]?){3,7}[0-9](?![0-9])""")
    private val auth = Regex("""(?i)(?:bearer\s+|(?:password|api[_-]?key|密码|口令)\s*[:：=]\s*)[^\s,;]+""")
    private val control = Regex("[\\p{Cc}&&[^\\n\\t]]|[\\u202A-\\u202E\\u2066-\\u2069]")

    fun scrub(input: String): String {
        val normalized = input.replace("\r\n", "\n").replace('\r', '\n')
        val clean = auth.replace(control.replace(normalized, ""), "••••••")
        return if (code.containsMatchIn(clean)) digits.replace(clean, "••••••") else clean
    }

    data class Preview(val text: String, val end: Int?, val cut: Boolean)

    fun page(text: String): Preview {
        val plain = scrub(text).trim()
        return Preview(plain.take(maxLength), null, plain.length > maxLength)
    }

    fun lines(file: File, start: Int, count: Int = 30): Preview {
        require(start > 0 && count in 1..100 && file.isFile && file.length() in 1L..maxTextBytes.toLong())
        val bytes = file.inputStream().use { source ->
            val buffer = ByteArray(maxTextBytes + 1)
            var n = 0
            while (n < buffer.size) {
                val r = source.read(buffer, n, buffer.size - n)
                if (r <= 0) break
                n += r
            }
            require(n in 1..maxTextBytes && buffer.take(n.coerceAtMost(2048)).none { it == 0.toByte() })
            ByteBuffer.wrap(buffer, 0, n)
        }
        // Fail closed on invalid UTF-8. Preserve line numbers and never evaluate spreadsheet cells.
        val decoded = Charsets.UTF_8.newDecoder().decode(bytes).toString().removePrefix("\uFEFF")
        val lines = scrub(decoded).lineSequence().drop(start - 1).take(count).toList()
        require(lines.isNotEmpty())
        val selected = lines.joinToString("\n")
        val shown = selected.take(maxLength)
        return Preview(shown, start + shown.count { it == '\n' }, shown.length < selected.length)
    }
}
