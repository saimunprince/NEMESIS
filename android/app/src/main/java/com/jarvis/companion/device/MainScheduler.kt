package com.jarvis.companion.device

import android.os.Handler
import android.os.Looper
import com.jarvis.companion.core.Cancel
import com.jarvis.companion.core.Scheduler

/** The main thread: everything the controller does runs here. */
class MainScheduler : Scheduler {
    private val handler = Handler(Looper.getMainLooper())

    override fun now(): Long = System.currentTimeMillis()

    override fun after(ms: Long, run: () -> Unit): Cancel {
        val task = Runnable(run)
        handler.postDelayed(task, ms.coerceAtLeast(0L))
        return Cancel { handler.removeCallbacks(task) }
    }

    /** Always later, never inside the caller: a callback never runs in the middle of another step. */
    override fun post(run: () -> Unit) {
        handler.post(run)
    }
}
