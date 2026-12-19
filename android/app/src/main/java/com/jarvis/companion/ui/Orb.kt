package com.jarvis.companion.ui

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The orb: a turning sphere of points, drawn here (no picture, no library), like the phone page's.
 * It always moves while it is on the screen; what it shows is real: [phase] is what the PC says
 * Jarvis is doing on the live call ("off" without a call), [level] is how loud the call is now.
 */
@Composable
fun Orb(phase: String, level: Float, modifier: Modifier = Modifier) {
    val points = remember { spherePoints() }
    val currentPhase by rememberUpdatedState(phase)
    val currentLevel by rememberUpdatedState(level)
    var time by remember { mutableFloatStateOf(0f) }
    var turn by remember { mutableFloatStateOf(0f) }
    var speed by remember { mutableFloatStateOf(0.12f) }
    var energy by remember { mutableFloatStateOf(0f) }
    var gather by remember { mutableFloatStateOf(1f) }

    LaunchedEffect(Unit) {
        var last = 0L
        while (true) {
            withFrameNanos { now ->
                val dt = if (last == 0L) 0f else min(0.05f, (now - last) / 1e9f)
                last = now
                val p = currentPhase
                val busy = p == "thinking" || p == "working"
                val want = when {
                    p == "off" -> 0.1f
                    busy -> 0.95f
                    p == "speaking" -> 0.42f
                    p == "connecting" -> 0.7f
                    else -> 0.24f
                }
                speed += (want - speed) * min(1f, dt * 3)
                turn += speed * dt
                gather += ((if (p == "connecting") 0.55f else 0f) - gather) * min(1f, dt * (if (p == "connecting") 5f else 2.2f))
                energy += ((if (p == "off") 0f else currentLevel) - energy) * min(1f, dt * 14)
                time += dt
            }
        }
    }

    Canvas(modifier) {
        val size = min(this.size.width, this.size.height)
        val p = currentPhase
        val busy = p == "thinking" || p == "working"
        val tint = when (p) {
            "working" -> Color(0xFFFFC478)
            "speaking" -> Color(0xFFE0F7FF)
            "thinking" -> Color(0xFF96CDFF)
            else -> Color(0xFFAAE4FF)
        }
        val r = size * 0.33f * (1 + energy * (if (p == "speaking") 0.1f else 0.16f))
        val cy = cos(turn)
        val sy = sin(turn)
        val cx = cos(0.38f)
        val sx = sin(0.38f)
        val dim = if (p == "off") 0.7f else 1f
        val center = Offset(this.size.width / 2, this.size.height / 2)
        for (pt in points) {
            var wave = sin(time * (1.1f + pt.seed * 1.7f) + pt.seed * 40) * (0.012f + energy * (if (p == "speaking") 0.2f else 0.07f))
            if (busy) wave += sin(pt.y * 7 - time * 3.2f) * 0.045f
            val k = pt.k * (1 + wave) + gather * (0.4f + pt.seed * 1.5f)
            val x = pt.x * k
            val y = pt.y * k
            val z = pt.z * k
            val x1 = x * cy + z * sy
            val z1 = z * cy - x * sy
            val y2 = y * cx - z1 * sx
            val z2 = z1 * cx + y * sx
            val depth = (z2 + 1.3f) / 2.3f
            val s = (if (pt.k < 1) 2.1f else 1.7f) * density * (0.5f + depth * 0.95f)
            val alpha = ((if (pt.k < 1) 0.95f else 0.22f + depth * 0.78f) * dim * (1 - gather * 0.5f)).coerceIn(0f, 1f)
            drawRect(tint.copy(alpha = alpha), topLeft = Offset(center.x + x1 * r - s / 2, center.y + y2 * r - s / 2), size = Size(s, s))
        }
    }
}

private class OrbPoint(val x: Float, val y: Float, val z: Float, val k: Float, val seed: Float)

/** Even points on a sphere (a spiral from pole to pole), then a small dense heart. */
private fun spherePoints(): List<OrbPoint> {
    val out = ArrayList<OrbPoint>()
    val shell = 700
    val core = 140
    for (i in 0 until shell) {
        val y = 1 - (2 * (i + 0.5f)) / shell
        val r = sqrt(1 - y * y)
        val a = i * 2.3999632f
        out.add(OrbPoint(cos(a) * r, y, sin(a) * r, 1f, (i * 0.618034f) % 1f))
    }
    for (i in 0 until core) {
        val u = ((i * 0.754877f) % 1f) * 2 - 1
        val a = i * 2.3999632f
        val r = sqrt(1 - u * u)
        val k = 0.05f + 0.2f * Math.pow(((i * 0.5698403f) % 1f).toDouble(), 1.6).toFloat()
        out.add(OrbPoint(cos(a) * r, u, sin(a) * r, k, (i * 0.381966f) % 1f))
    }
    return out
}
