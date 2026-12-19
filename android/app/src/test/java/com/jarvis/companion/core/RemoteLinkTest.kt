package com.jarvis.companion.core

import com.jarvis.companion.protocol.ApprovalBook
import com.jarvis.companion.protocol.DeviceProtocol
import com.jarvis.companion.protocol.DeviceProtocol.Event
import com.jarvis.companion.protocol.Json
import com.jarvis.companion.protocol.LinkBook
import com.jarvis.companion.protocol.MemoryStore
import com.jarvis.companion.protocol.obj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The phone's side of Jarvis Remote against a recorded channel, a fake call and a fake clock:
 * linking, signed requests inside sessions, approvals that are never sent late, the call's
 * signalling, photos, revoke, and the emergency stop.
 */
class RemoteLinkTest {
    private val pcId = "pc-12345678"

    private fun desktop(id: String = pcId, label: String = "Office PC") = mapOf(
        "role" to "desktop", "deviceId" to id, "label" to label, "app" to "Jarvis",
        "soul" to mapOf("active" to mapOf("id" to "c1", "name" to "Nova"), "characters" to listOf(mapOf("id" to "c1", "name" to "Nova"), mapOf("id" to "c2", "name" to "Atlas"))),
        "sessions" to mapOf("activeId" to "s1", "list" to listOf(mapOf("id" to "s1", "title" to "Plans"))),
    )

    private inner class Rig(flags: Flags = Flags(), reportsClose: Boolean = true) {
        val store = MemoryStore()
        val ids = FakeIdentities()
        val clock = FakeScheduler()
        val calls = ArrayList<FakeCall>()
        val link = RemoteLink(store, ids, clock, { FakeCall().also { calls.add(it) } }, flags)
        val ch = FakeChannel(reportsClose)

        init {
            link.start(ch)
            ch.up()
            ch.presence(desktop())
        }

        val state get() = link.state.value
        val deviceId get() = ids.made!!.deviceId

        fun linkPhone(perms: List<String> = listOf("talk", "progress")) {
            link.startLink("Pixel 9")
            val enrol = ch.last().second
            ch.pc(Event.ENROL_REPLY, mapOf("deviceId" to enrol["deviceId"], "target" to pcId, "nonce" to DeviceProtocol.randomId()))
            ch.pc(Event.ENROLLED, mapOf("deviceId" to deviceId, "target" to pcId, "permissions" to perms))
        }

        /** Answers the newest session request as the PC would. */
        fun grantSession(perms: List<String>, expiresIn: Long = 12 * 3_600_000L): String {
            val req = ch.requests().last { it["kind"] == "session" }
            val id = req["sessionId"] as String
            ch.pc(Event.SESSION, mapOf("deviceId" to deviceId, "target" to pcId, "sessionId" to id, "expiresAt" to clock.time + expiresIn, "permissions" to perms))
            return id
        }

        fun kinds() = ch.requests().map { it["kind"] }
    }

    // ── linking ─────────────────────────────────────────────────────────────────────────────

    @Test
    fun linking_sendsTheEnrolmentShowsTheSameCodeAsThePcAndEndsLinked() {
        val r = Rig()
        r.link.startLink("Pixel 9")
        val (event, enrol) = r.ch.last()
        assertEquals(Event.ENROL, event)
        assertEquals("android", enrol["platform"])
        assertEquals(pcId, enrol["target"])
        assertEquals(r.ids.made!!.publicKeyB64, enrol["publicKey"])
        val pcNonce = DeviceProtocol.randomId()
        r.ch.pc(Event.ENROL_REPLY, mapOf("deviceId" to r.deviceId, "target" to pcId, "nonce" to pcNonce))
        val expected = DeviceProtocol.pairingCode(enrol["publicKey"] as String, enrol["nonce"] as String, pcNonce)
        assertEquals(expected, r.state.linking!!.code)
        r.ch.pc(Event.ENROLLED, mapOf("deviceId" to r.deviceId, "target" to pcId, "permissions" to listOf("talk", "progress", "root")))
        assertNull(r.state.linking)
        assertEquals(listOf("talk", "progress"), r.state.linked[pcId])
        assertEquals("linked", r.state.note!!.code)
    }

    @Test
    fun linking_noAnswerAndCodeTimeoutAndRefusal() {
        val r = Rig()
        r.link.startLink("Pixel")
        r.clock.advance(RemoteLink.ENROL_WAIT_MS)
        assertNull(r.state.linking)
        assertEquals("link_no_answer", r.state.note!!.code)

        r.link.startLink("Pixel")
        r.ch.pc(Event.ENROL_REPLY, mapOf("deviceId" to r.deviceId, "target" to pcId, "nonce" to DeviceProtocol.randomId()))
        r.clock.advance(DeviceProtocol.ENROL_CODE_MS)
        assertEquals("link_code_timeout", r.state.note!!.code)

        r.link.startLink("Pixel")
        r.ch.pc(Event.ENROL_REFUSED, mapOf("deviceId" to r.deviceId, "target" to pcId, "code" to "locked"))
        assertEquals("link_refused", r.state.note!!.code)
        assertEquals("locked", r.state.note!!.detail)
        assertFalse(r.state.isLinked(pcId))
    }

    @Test
    fun linking_withoutAKeyStoreSaysSoAndSendsNothing() {
        val r = Rig()
        r.ids.fail = true
        r.link.startLink("Pixel")
        assertEquals("no_key", r.state.note!!.code)
        assertTrue(r.ch.sent.isEmpty())
    }

    @Test
    fun messagesForAnotherPhoneAreIgnored() {
        val r = Rig()
        r.link.startLink("Pixel")
        r.ch.pc(Event.ENROLLED, mapOf("deviceId" to DeviceProtocol.randomId(), "target" to pcId, "permissions" to listOf("talk")))
        assertFalse(r.state.isLinked(pcId))
        assertNotNull(r.state.linking)
    }

    // ── signed requests and sessions ────────────────────────────────────────────────────────

    @Test
    fun aRequestAsksForASessionFirstAndGoesOutSignedInsideIt() {
        val r = Rig()
        r.linkPhone()
        r.link.newConversation()
        assertEquals(listOf("session"), r.kinds())
        val session = r.grantSession(listOf("talk", "progress"))
        assertEquals(listOf("session", "chat"), r.kinds())
        val chat = r.ch.requests().last()
        assertEquals(session, chat["sessionId"])
        assertEquals(mapOf("target" to pcId, "action" to "new"), chat["body"])
        assertEquals(r.deviceId, chat["deviceId"])
        // Every request is signed with the phone's key and counts up.
        for (req in r.ch.requests()) assertTrue(r.ids.key.verifies(req))
        val counters = r.ch.requests().map { (it["counter"] as Long) }
        assertTrue(counters.zipWithNext().all { (a, b) -> b > a })
        // The next one reuses the live session.
        r.link.openConversation("s1")
        assertEquals(listOf("session", "chat", "chat"), r.kinds())
    }

    @Test
    fun aSessionThatDoesNotComeDropsTheRequestForGood() {
        val r = Rig()
        r.linkPhone()
        r.link.newConversation()
        r.clock.advance(RemoteLink.SESSION_WAIT_MS)
        assertEquals("no_answer", r.state.note!!.code)
        // The PC answers late: nothing that waited is sent now.
        r.grantSession(listOf("talk"))
        assertEquals(listOf("session"), r.kinds())
    }

    @Test
    fun aChannelThatDropsDropsWaitingRequests() {
        val r = Rig()
        r.linkPhone()
        r.link.newConversation()
        r.ch.down()
        r.ch.up()
        r.grantSession(listOf("talk"))
        assertEquals(listOf("session"), r.kinds())
    }

    @Test
    fun requestsNeedALinkAndThePermission() {
        val r = Rig()
        r.link.newConversation()
        assertEquals("not_linked", r.state.note!!.code)
        r.linkPhone()
        r.link.setCharacter("c2")
        assertEquals("not_permitted", r.state.note!!.code)
        assertTrue(r.ch.requests().isEmpty())
    }

    @Test
    fun revokedOrUnknownForgetsTheLink() {
        val r = Rig()
        r.linkPhone()
        r.link.newConversation()
        val req = r.ch.requests().last()
        r.ch.pc(Event.REFUSED, mapOf("deviceId" to r.deviceId, "target" to pcId, "code" to "unknown_device", "kind" to "session", "counter" to req["counter"]))
        assertFalse(r.state.isLinked(pcId))
        assertEquals("not_linked", r.state.note!!.code)
    }

    @Test
    fun permissionsChangeOnThePcAreKept() {
        val r = Rig()
        r.linkPhone()
        r.ch.pc(Event.PERMISSIONS, mapOf("deviceId" to r.deviceId, "target" to pcId, "permissions" to listOf("talk", "settings")))
        assertTrue(r.state.allowed(pcId, "settings"))
        r.link.setCharacter("c2")
        r.grantSession(listOf("talk", "settings"))
        assertEquals(mapOf("target" to pcId, "characterId" to "c2"), r.ch.requests().last()["body"])
    }

    @Test
    fun aSessionThePcForgotIsAskedForAgainAndTheRequestSentOnceMore() {
        val r = Rig()
        r.linkPhone()
        r.link.newConversation()
        r.grantSession(listOf("talk"))
        val chat = r.ch.requests().last()
        // The PC restarted: it no longer knows the session.
        r.ch.pc(Event.REFUSED, mapOf("deviceId" to r.deviceId, "target" to pcId, "code" to "no_session", "kind" to "chat", "counter" to chat["counter"]))
        assertEquals(listOf("session", "chat", "session"), r.kinds())
        val fresh = r.grantSession(listOf("talk"))
        assertEquals(listOf("session", "chat", "session", "chat"), r.kinds())
        val again = r.ch.requests().last()
        assertEquals(fresh, again["sessionId"])
        // Refused the same way again: not a third time.
        r.ch.pc(Event.REFUSED, mapOf("deviceId" to r.deviceId, "target" to pcId, "code" to "no_session", "kind" to "chat", "counter" to again["counter"]))
        assertEquals(4, r.ch.requests().size)
    }

    @Test
    fun approval_retriedAfterALostSessionOnlyWhileInTime() {
        val r = Rig()
        r.linkPhone(listOf("talk", "approve"))
        r.ask(expiresIn = 3_000L)
        r.link.answer(qid, true)
        r.grantSession(listOf("talk", "approve"))
        val req = r.ch.requests().last()
        r.clock.advance(3_000L)
        r.ch.pc(Event.REFUSED, mapOf("deviceId" to r.deviceId, "target" to pcId, "code" to "no_session", "kind" to "approve", "counter" to req["counter"]))
        r.grantSession(listOf("talk", "approve"))
        assertEquals(listOf("session", "approve", "session"), r.kinds())
        assertEquals(ApprovalBook.State.EXPIRED, r.state.approvals.single().state)
    }

    @Test
    fun staleClockIsSaid() {
        val r = Rig()
        r.linkPhone()
        r.link.newConversation()
        val req = r.ch.requests().last()
        r.ch.pc(Event.REFUSED, mapOf("deviceId" to r.deviceId, "target" to pcId, "code" to "stale", "kind" to "session", "counter" to req["counter"]))
        assertEquals("stale", r.state.note!!.code)
        assertTrue(r.state.isLinked(pcId))
    }

    // ── approvals ───────────────────────────────────────────────────────────────────────────

    private val qid = "0123456789abcdef0123456789abcdef"

    private fun Rig.ask(expiresIn: Long = 90_000L) =
        ch.pc(Event.APPROVAL_ASKED, mapOf("target" to pcId, "approvalId" to qid, "question" to "Delete 3 files?", "expiresAt" to clock.time + expiresIn))

    @Test
    fun approval_answeredInTimeIsSentAndShownDoneOnlyWhenThePcSaysSo() {
        val r = Rig()
        r.linkPhone(listOf("talk", "approve"))
        r.ask()
        assertEquals(ApprovalBook.State.WAITING, r.state.approvals.single().state)
        r.link.answer(qid, true)
        r.grantSession(listOf("talk", "approve"))
        val req = r.ch.requests().last()
        assertEquals("approve", req["kind"])
        assertEquals(mapOf("target" to pcId, "approvalId" to qid, "approved" to true), req["body"])
        assertEquals(ApprovalBook.State.SENDING, r.state.approvals.single().state)
        r.ch.pc(Event.APPROVE_RESULT, mapOf("deviceId" to r.deviceId, "target" to pcId, "approvalId" to qid, "ok" to true, "code" to ""))
        assertEquals(ApprovalBook.State.APPROVED, r.state.approvals.single().state)
    }

    @Test
    fun approval_tooLateIsShownExpiredAndNothingIsSent() {
        val r = Rig()
        r.linkPhone(listOf("talk", "approve"))
        r.ask(expiresIn = 10_000L)
        r.clock.advance(10_000L)
        assertEquals(ApprovalBook.State.EXPIRED, r.state.approvals.single().state)
        r.link.answer(qid, true)
        assertEquals("approve_too_late", r.state.note!!.code)
        assertTrue(r.ch.requests().isEmpty())
    }

    @Test
    fun approval_neverSentAfterItsTimeEvenWhenTheSessionComesBack() {
        val r = Rig()
        r.linkPhone(listOf("talk", "approve"))
        r.ask(expiresIn = 5_000L)
        r.link.answer(qid, false)
        assertEquals(listOf("session"), r.kinds())
        // The session answer arrives after the question's time (but within the session wait).
        r.clock.advance(6_000L)
        r.grantSession(listOf("talk", "approve"))
        assertEquals(listOf("session"), r.kinds())
        assertEquals(ApprovalBook.State.EXPIRED, r.state.approvals.single().state)
        // A reconnect later does not send it either.
        r.ch.down()
        r.ch.up()
        r.clock.advance(60_000L)
        assertEquals(listOf("session"), r.kinds())
    }

    @Test
    fun approval_aPcRefusalIsShownAsSuch() {
        val r = Rig()
        r.linkPhone(listOf("talk", "approve"))
        r.ask()
        r.link.answer(qid, true)
        r.grantSession(listOf("talk", "approve"))
        val req = r.ch.requests().last()
        r.ch.pc(Event.REFUSED, mapOf("deviceId" to r.deviceId, "target" to pcId, "code" to "locked", "kind" to "approve", "counter" to req["counter"]))
        val a = r.state.approvals.single()
        assertEquals(ApprovalBook.State.REFUSED, a.state)
        assertEquals("locked", a.code)
    }

    @Test
    fun approval_questionsFromAPcThatMayNotBeAnsweredAreIgnored() {
        val r = Rig()
        r.ask()
        assertTrue(r.state.approvals.isEmpty()) // not linked
        r.linkPhone(listOf("talk"))
        r.ask()
        assertTrue(r.state.approvals.isEmpty()) // linked, but no "approve"
    }

    // ── the call ────────────────────────────────────────────────────────────────────────────

    private fun Rig.callUp(perms: List<String> = listOf("talk", "send_photo")): FakeCall {
        linkPhone(perms)
        link.startCall(listOf(mapOf("urls" to "stun:example.org")))
        val call = calls.last()
        call.listener!!.onOffer("v=0 offer")
        grantSession(perms)
        return call
    }

    @Test
    fun call_offerAnswerIceStateAndHangUpFromThePc() {
        val r = Rig()
        val call = r.callUp()
        val offer = r.ch.requests().last()
        assertEquals("offer", offer["kind"])
        val body = offer["body"].obj()!!
        assertEquals("v=0 offer", body["sdp"])
        assertEquals(pcId, body["target"])
        val callId = body["callId"] as String
        assertEquals(callId, r.state.call!!.id)

        r.ch.pc(Event.ANSWER, mapOf("callId" to callId, "sdp" to "v=0 answer"))
        assertEquals("v=0 answer", call.gotAnswer)
        r.ch.pc(Event.ICE, mapOf("callId" to callId, "from" to "desktop", "candidates" to listOf(mapOf("candidate" to "candidate:1", "sdpMid" to "0", "sdpMLineIndex" to 0))))
        assertEquals(1, call.candidates.size)

        call.listener!!.onCandidate(mapOf("candidate" to "candidate:a", "sdpMid" to "0", "sdpMLineIndex" to 0))
        call.listener!!.onCandidate(mapOf("candidate" to "candidate:b", "sdpMid" to "0", "sdpMLineIndex" to 0))
        r.clock.advance(RemoteLink.ICE_BATCH_MS)
        val ice = r.ch.requests().last()
        assertEquals("ice", ice["kind"])
        assertEquals(2, (ice["body"].obj()!!["candidates"] as List<*>).size)

        r.ch.pc(Event.STATE, mapOf("callId" to callId, "phase" to "thinking", "heard" to "what's next", "activity" to ""))
        assertEquals("thinking", r.state.call!!.phase)
        assertEquals("what's next", r.state.call!!.heard)

        r.ch.pc(Event.HANGUP, mapOf("callId" to callId, "from" to "desktop", "reason" to "locked"))
        assertNull(r.state.call)
        assertTrue(call.ended)
        assertEquals("locked", r.state.note!!.code)
    }

    @Test
    fun call_noAnswerInTimeEndsItAndTellsThePc() {
        val r = Rig()
        val call = r.callUp()
        r.clock.advance(RemoteLink.CALL_ANSWER_MS)
        assertNull(r.state.call)
        assertTrue(call.ended)
        assertEquals("no_answer", r.state.note!!.code)
        assertEquals("hangup", r.ch.requests().last()["kind"])
    }

    @Test
    fun call_revokedMidCallEndsItAndForgetsTheLink() {
        val r = Rig()
        val call = r.callUp()
        r.ch.pc(Event.REVOKED, mapOf("deviceId" to r.deviceId, "target" to pcId))
        assertNull(r.state.call)
        assertTrue(call.ended)
        assertFalse(r.state.isLinked(pcId))
        assertEquals("revoked", r.state.note!!.code)
    }

    @Test
    fun call_answerForAnotherCallIsIgnored() {
        val r = Rig()
        val call = r.callUp()
        r.ch.pc(Event.ANSWER, mapOf("callId" to "someone-else", "sdp" to "v=0"))
        assertNull(call.gotAnswer)
        r.ch.pc(Event.HANGUP, mapOf("callId" to "someone-else", "from" to "desktop", "reason" to "ended"))
        assertNotNull(r.state.call)
    }

    // ── photos ──────────────────────────────────────────────────────────────────────────────

    @Test
    fun photo_goesInChunksBetweenAHeaderAndAnEndAndIsDoneOnlyOnTheAck() {
        val r = Rig()
        val call = r.callUp()
        val bytes = ByteArray(40_000) { (it % 251).toByte() }
        r.link.sendPhoto(bytes)
        val head = Json.parse(call.texts.first()).obj()!!
        assertEquals("photo", head["t"])
        assertEquals(40_000L, head["size"])
        assertEquals(3, call.chunks.size)
        assertEquals(40_000, call.chunks.sumOf { it.size })
        val end = Json.parse(call.texts.last()).obj()!!
        assertEquals("end", end["t"])
        assertEquals(PhotoView.State.WAITING, r.state.photo!!.state)
        call.listener!!.onPhotoText("""{"t":"ack","id":"${head["id"]}","ok":true}""")
        assertEquals(PhotoView.State.DONE, r.state.photo!!.state)
    }

    @Test
    fun photo_waitsWhileTheLineIsFull() {
        val r = Rig()
        val call = r.callUp()
        call.buffered = 1_000_000L
        r.link.sendPhoto(ByteArray(20_000))
        assertEquals(0, call.chunks.size)
        call.buffered = 0
        r.clock.advance(RemoteLink.PHOTO_PUMP_MS)
        assertEquals(2, call.chunks.size)
    }

    @Test
    fun photo_refusedWithoutPermissionWithoutCallOrTooLarge() {
        val r = Rig()
        r.link.sendPhoto(ByteArray(10))
        assertEquals("photo_needs_call", r.state.note!!.code)
        val call = r.callUp(listOf("talk"))
        r.link.sendPhoto(ByteArray(10))
        assertEquals("photo_not_permitted", r.state.note!!.code)
        assertTrue(call.texts.isEmpty())
    }

    @Test
    fun photo_aPcRefusalShowsItsReason() {
        val r = Rig()
        val call = r.callUp()
        r.link.sendPhoto(ByteArray(10))
        val id = Json.parse(call.texts.first()).obj()!!["id"]
        call.listener!!.onPhotoText("""{"t":"ack","id":"$id","ok":false,"reason":"busy"}""")
        assertEquals(PhotoView.State.FAILED, r.state.photo!!.state)
        assertEquals("busy", r.state.photo!!.reason)
    }

    // ── stop ────────────────────────────────────────────────────────────────────────────────

    @Test
    fun emergencyStop_hangsUpFirstThenDropsEverythingAndLeavesTheChannel() {
        val r = Rig()
        val call = r.callUp()
        r.ch.pc(Event.ANSWER, mapOf("callId" to r.state.call!!.id, "sdp" to "v=0 answer"))
        r.link.stop(emergency = true)
        assertEquals("hangup", r.ch.requests().last()["kind"])
        assertTrue(call.ended)
        assertTrue(r.ch.closed)
        assertTrue(r.state.stopped)
        assertEquals(ChannelStatus.CLOSED, r.state.channel)
        val count = r.ch.attempts.size
        // Nothing is even tried after a stop (attempts counts sends the closed channel refused).
        r.link.newConversation()
        r.link.startLink("Pixel")
        r.clock.advance(RemoteLink.SESSION_WAIT_MS)
        assertEquals(count, r.ch.attempts.size)
    }

    /** Stop, Reconnect, then the PC's late session answer for the request made before the stop. */
    private fun stopDropsWaitingRequest(reportsClose: Boolean) {
        val r = Rig(reportsClose = reportsClose)
        r.linkPhone()
        r.link.newConversation()
        val asked = r.ch.requests().single { it["kind"] == "session" }
        r.link.stop(emergency = true)
        val again = FakeChannel(reportsClose)
        r.link.start(again)
        again.up()
        assertFalse(r.state.stopped)
        again.pc(Event.SESSION, mapOf("deviceId" to r.deviceId, "target" to pcId, "sessionId" to asked["sessionId"], "expiresAt" to r.clock.time + 3_600_000L, "permissions" to listOf("talk", "progress")))
        r.clock.advance(RemoteLink.SESSION_WAIT_MS)
        assertTrue(again.attemptedRequests().isEmpty())
        assertEquals(listOf("session"), r.ch.attemptedRequests().map { it["kind"] })
    }

    @Test
    fun emergencyStop_dropsAWaitingRequestWhenTheChannelReportsItsClose() = stopDropsWaitingRequest(reportsClose = true)

    @Test
    fun emergencyStop_dropsAWaitingRequestEvenWhenTheChannelSaysNothingOnClose() = stopDropsWaitingRequest(reportsClose = false)

    @Test
    fun emergencyStop_aLateRefusalOfARequestSentBeforeTheStopSendsNothingAfterReconnect() {
        for (reportsClose in listOf(true, false)) {
            val r = Rig(reportsClose = reportsClose)
            r.linkPhone()
            r.link.newConversation()
            r.grantSession(listOf("talk", "progress"))
            val chat = r.ch.requests().last()
            assertEquals("chat", chat["kind"])
            r.link.stop(emergency = true)
            val again = FakeChannel(reportsClose)
            r.link.start(again)
            again.up()
            // The PC had restarted: its "no_session" for the old chat arrives on the new channel.
            again.pc(Event.REFUSED, mapOf("deviceId" to r.deviceId, "target" to pcId, "code" to "no_session", "kind" to "chat", "counter" to chat["counter"]))
            r.clock.advance(RemoteLink.SESSION_WAIT_MS)
            assertTrue(again.attemptedRequests().isEmpty())
        }
    }

    @Test
    fun aNewChannelForgetsRequestsSentOnTheOldOne() {
        val r = Rig()
        r.linkPhone()
        r.link.newConversation()
        r.grantSession(listOf("talk", "progress"))
        val chat = r.ch.requests().last()
        // A new channel without a stop (Reconnect after the channel failed, for example).
        val again = FakeChannel()
        r.link.start(again)
        again.up()
        again.pc(Event.REFUSED, mapOf("deviceId" to r.deviceId, "target" to pcId, "code" to "no_session", "kind" to "chat", "counter" to chat["counter"]))
        assertTrue(again.attemptedRequests().isEmpty())
    }

    // ── accounts ────────────────────────────────────────────────────────────────────────────

    @Test
    fun signOut_keepsLinksForTheSameAccountAndForgetsThemForAnother() {
        val r = Rig()
        r.link.useAccount("user-a")
        r.linkPhone()
        r.link.choosePc(pcId)
        r.link.signedOut()
        r.link.useAccount("user-a")
        assertTrue(r.state.isLinked(pcId))

        r.link.signedOut()
        r.link.useAccount("user-b")
        assertTrue(r.state.linked.isEmpty())
        assertTrue(r.state.sessions.isEmpty())
        assertNull(r.store.get(RemoteLink.TARGET_KEY))
        // Kept on the phone, so a restart does not bring them back.
        assertTrue(LinkBook(r.store).snapshot().isEmpty())
        assertEquals("user-b", r.store.get(RemoteLink.ACCOUNT_KEY))
    }

    @Test
    fun useAccount_atFirstSignInDropsLinksOfAnUnknownAccount() {
        val r = Rig()
        r.linkPhone()
        r.link.useAccount("user-a")
        assertTrue(r.state.linked.isEmpty())
    }

    // ── what the screen shows ───────────────────────────────────────────────────────────────

    @Test
    fun presence_listsPcsAndPrefersALinkedOne() {
        val r = Rig()
        r.linkPhone()
        r.ch.presence(desktop("pc-aaaaaaaa", "Laptop"), desktop())
        assertEquals(2, r.state.pcs.size)
        assertEquals(pcId, r.state.target)
        r.link.choosePc("pc-aaaaaaaa")
        assertEquals("pc-aaaaaaaa", r.state.target)
        assertEquals(listOf("c1", "c2"), r.state.targetPc!!.characters.map { it.id })
        assertEquals("Plans", r.state.targetPc!!.conversations.single().name)
    }

    @Test
    fun tasks_areShownWhileFreshOnly() {
        val r = Rig()
        r.ch.pc(Event.TASKS, mapOf("tasks" to listOf(
            mapOf("status" to "running", "goal" to "Sort mail", "done" to 1, "total" to 3),
            mapOf("status" to "done", "goal" to "Old"),
            mapOf("status" to "needs_input", "goal" to "Book table", "detail" to "Which day?"),
        ), "at" to r.clock.time))
        assertEquals(listOf("Sort mail", "Book table"), r.state.freshTasks().map { it.goal })
        r.clock.advance(RemoteLink.TASKS_FRESH_MS)
        assertTrue(r.state.freshTasks().isEmpty())
    }

    @Test
    fun typedChat_isOffByDefaultAndSendsNothing() {
        val r = Rig()
        r.linkPhone()
        r.link.sendText("hello")
        assertEquals("typed_chat_off", r.state.note!!.code)
        assertTrue(r.ch.requests().isEmpty())
    }

    @Test
    fun typedChat_whenOnIsSentAsTheProposedKindAndShownSentOnlyOnTheResult() {
        val r = Rig(Flags(typedChat = true))
        r.linkPhone()
        r.link.sendText("  hello  ")
        r.grantSession(listOf("talk"))
        val req = r.ch.requests().last()
        assertEquals("say", req["kind"])
        val body = req["body"].obj()!!
        assertEquals("hello", body["text"])
        assertEquals(ChatLine.State.SENDING, r.state.chat.single().state)
        r.ch.pc(Event.SAY_RESULT, mapOf("deviceId" to r.deviceId, "target" to pcId, "id" to body["id"], "ok" to true))
        assertEquals(ChatLine.State.SENT, r.state.chat.single().state)
    }
}
