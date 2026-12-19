package com.jarvis.companion.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** The Jarvis look: night background, cyan glow, quiet panels. Plain rounded panels, no corner marks. */
object Palette {
    val Night = Color(0xFF05080C)
    val Panel = Color(0xFF0B1118)
    val PanelHigh = Color(0xFF111A24)
    val Line = Color(0xFF1C2A38)
    val Glow = Color(0xFF5CE1FF)
    val GlowSoft = Color(0xFFAAE4FF)
    val Text = Color(0xFFE6F4FA)
    val Muted = Color(0xFF8AA0AE)
    val Danger = Color(0xFFFF5A5F)
    val Amber = Color(0xFFFFC478)
    val Good = Color(0xFF6EE7A8)
}

@Composable
fun JarvisTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Palette.Glow,
            onPrimary = Palette.Night,
            secondary = Palette.GlowSoft,
            background = Palette.Night,
            onBackground = Palette.Text,
            surface = Palette.Panel,
            onSurface = Palette.Text,
            surfaceVariant = Palette.PanelHigh,
            onSurfaceVariant = Palette.Muted,
            outline = Palette.Line,
            error = Palette.Danger,
        ),
        content = content,
    )
}

@Composable
fun Panel(modifier: Modifier = Modifier, accent: Color = Palette.Line, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(Palette.Panel)
            .border(BorderStroke(1.dp, accent), RoundedCornerShape(16.dp))
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        content = content,
    )
}

@Composable
fun Title(text: String) = Text(text, color = Palette.Text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)

@Composable
fun Body(text: String, color: Color = Palette.Muted) = Text(text, color = color, fontSize = 14.sp, lineHeight = 20.sp)

@Composable
fun NoteLine(text: String?, good: Boolean = false) {
    if (text.isNullOrEmpty()) return
    Text(text, color = if (good) Palette.Good else Palette.Amber, fontSize = 14.sp, lineHeight = 20.sp)
}

@Composable
fun GlowButton(text: String, enabled: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(containerColor = Palette.Glow, contentColor = Palette.Night, disabledContainerColor = Palette.PanelHigh, disabledContentColor = Palette.Muted),
    ) { Text(text, fontWeight = FontWeight.SemiBold) }
}

@Composable
fun QuietButton(text: String, enabled: Boolean = true, modifier: Modifier = Modifier, color: Color = Palette.GlowSoft, onClick: () -> Unit) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, if (enabled) color.copy(alpha = 0.6f) else Palette.Line),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = color, disabledContentColor = Palette.Muted),
    ) { Text(text) }
}

@Composable
fun StopButton(text: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(containerColor = Palette.Danger, contentColor = Color.White),
    ) { Text(text, fontWeight = FontWeight.Bold) }
}

@Composable
fun Field(value: String, onChange: (String) -> Unit, label: String, secret: Boolean = false, keyboard: KeyboardType = KeyboardType.Text, modifier: Modifier = Modifier.fillMaxWidth()) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(label) },
        singleLine = true,
        visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else keyboard, autoCorrectEnabled = false),
        modifier = modifier,
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = Palette.Glow,
            unfocusedBorderColor = Palette.Line,
            focusedLabelColor = Palette.Glow,
            cursorColor = Palette.Glow,
        ),
    )
}

/** A status dot: lit when [on]. */
@Composable
fun Dot(on: Boolean, color: Color = Palette.Good) {
    Box(Modifier.size(9.dp).clip(CircleShape).background(if (on) color else Palette.Line))
}

/**
 * The app's own chooser (never the platform's drop-down): the current choice, and when tapped the
 * whole list below it. Every entry is a real option the PC announced.
 */
@Composable
fun Chooser(label: String, current: String?, options: List<Pair<String, String>>, enabled: Boolean = true, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val shown = options.firstOrNull { it.first == current }?.second ?: "—"
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, color = Palette.Muted, fontSize = 12.sp)
        Row(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(Palette.PanelHigh)
                .border(1.dp, if (open) Palette.Glow else Palette.Line, RoundedCornerShape(12.dp))
                .clickable(enabled = enabled && options.isNotEmpty()) { open = !open }
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(shown, color = if (enabled) Palette.Text else Palette.Muted, modifier = Modifier.weight(1f))
            Text(if (open) "▴" else "▾", color = Palette.Muted)
        }
        if (open && enabled) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(Palette.PanelHigh)
                    .border(1.dp, Palette.Line, RoundedCornerShape(12.dp)),
            ) {
                for ((id, name) in options) {
                    Text(
                        name,
                        color = if (id == current) Palette.Glow else Palette.Text,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { open = false; onPick(id) }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                    )
                }
            }
        }
    }
}
