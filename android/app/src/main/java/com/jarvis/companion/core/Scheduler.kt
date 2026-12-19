package com.jarvis.companion.core

/** Something that can be called off. */
fun interface Cancel {
    fun cancel()
}

/**
 * The clock and the timers the app's logic uses. On the phone: the main thread's Handler and the
 * system clock. In tests: a fake clock that only moves when the test moves it, so every time rule
 * (session renewal, approval deadlines, linking timeouts) is tested exactly.
 *
 * Everything the controller does runs on the one thread this scheduler runs on.
 */
interface Scheduler {
    /** Milliseconds since 1970 (UTC). */
    fun now(): Long

    /** Runs [run] once after [ms] milliseconds on the scheduler's thread. */
    fun after(ms: Long, run: () -> Unit): Cancel

    /** Runs [run] on the scheduler's thread as soon as it can (from any thread). */
    fun post(run: () -> Unit)
}
