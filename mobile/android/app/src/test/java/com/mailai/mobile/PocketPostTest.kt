package com.mailai.mobile

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import java.time.LocalDate
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PocketPostTest {
    @Test fun growthCountsOnlyDistinctActiveDatesAndPersistsCelebrations() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        var post = PocketPost(context)
        for (day in 1..92) {
            val date = LocalDate.of(2026, 12, 24).plusDays(day * 2L)
            post.visit(date)
            post.visit(date)
            post.visit(date.minusDays(1))
            assertEquals(day, post.days)
            assertEquals(listOf(1, 7, 30, 90).last { it <= day }, post.stage.day)
            assertEquals(day in listOf(7, 30, 90), post.claimUpgrade())
            post = PocketPost(context)
            assertFalse(post.claimUpgrade())
        }
    }

    @Test fun missedCelebrationDoesNotReplay() {
        val post = PocketPost(ApplicationProvider.getApplicationContext())
        for (day in 1..8) post.visit(LocalDate.of(2026, 12, day))
        assertEquals(PocketStage.Scarf, post.stage)
        assertFalse(post.claimUpgrade())
    }
}
