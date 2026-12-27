package com.mailai.mobile

import com.mailai.mobile.materials.MaterialExcerpt
import java.io.File
import org.junit.Assert.*
import org.junit.Test

class MaterialExcerptTest {
    @Test fun readsOnlySelectedRowsAndMasksCodes() {
        val f = File.createTempFile("excerpt", ".csv")
        try {
            f.writeText("name,number\r\n校验,验证码 694130\r\n尾,secret")
            val range = MaterialExcerpt.lines(f, 2, 1)
            assertEquals("校验,验证码 ••••••", range.text)
            assertEquals(2, range.end)
            assertTrue(runCatching { MaterialExcerpt.lines(f, 6) }.isFailure)
            assertTrue(runCatching { MaterialExcerpt.lines(f, 1, 101) }.isFailure)
            f.writeBytes(byteArrayOf(0,1,2))
            assertTrue(runCatching { MaterialExcerpt.lines(f, 1) }.isFailure)
        } finally { f.delete() }
    }

    @Test fun capsAndCleansExcerpts() {
        val sample = MaterialExcerpt.page("password=BAD\n" + "文".repeat(4400))
        assertTrue(sample.cut)
        assertEquals(4000, sample.text.length)
        assertFalse(sample.text.contains("BAD"))
    }
}
