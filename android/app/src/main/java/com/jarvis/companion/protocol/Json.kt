package com.jarvis.companion.protocol

/**
 * A small JSON reader and the canonical JSON writer of docs/DEVICE_PROTOCOL.md section 5.
 *
 * Values are plain Kotlin: `Map<String, Any?>` for objects, `List<Any?>` for arrays, `String`,
 * `Long` (every whole number read), `Double` (a number with a fraction or exponent), `Boolean`
 * and `null`. Plain Kotlin, no Android classes, so the JVM unit tests cover it exactly.
 *
 * The writer is the exact text the PC signs and checks: keys sorted by UTF-16 code unit, no
 * spaces, integers only, and strings escaped the way JavaScript's JSON.stringify escapes them.
 * Every message this app sends is written with it, signed or not.
 */
object Json {
    /** The largest integer JavaScript holds exactly (2^53 - 1); the PC refuses anything larger. */
    const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L

    class NotCanonical(message: String) : IllegalArgumentException(message)

    class ParseError(message: String) : IllegalArgumentException(message)

    /** The canonical text of [value]. Throws [NotCanonical] for a fraction, NaN, infinity or a non-JSON value. */
    fun canonical(value: Any?): String = StringBuilder().also { write(value, it, 0) }.toString()

    private fun write(value: Any?, out: StringBuilder, depth: Int) {
        // The PC gives up past 32 levels; so does this side.
        if (depth > 32) throw NotCanonical("nested too deep")
        when (value) {
            null -> out.append("null")
            is Boolean -> out.append(if (value) "true" else "false")
            is String -> quote(value, out)
            is Int, is Long, is Short, is Byte -> {
                val n = (value as Number).toLong()
                if (n > MAX_SAFE_INTEGER || n < -MAX_SAFE_INTEGER) throw NotCanonical("integer out of range")
                out.append(n)
            }
            is Double, is Float -> {
                // JavaScript has one number type: 5.0 is 5 there. A fraction has no canonical form.
                val d = (value as Number).toDouble()
                if (d.isNaN() || d.isInfinite() || d != Math.floor(d) || Math.abs(d) > MAX_SAFE_INTEGER) throw NotCanonical("not an integer")
                out.append(d.toLong())
            }
            is Map<*, *> -> {
                val keys = value.keys.map { it as? String ?: throw NotCanonical("object key is not a string") }
                    // JavaScript's undefined is left out; Kotlin has none, so every key is written.
                    .sorted()
                out.append('{')
                keys.forEachIndexed { i, key ->
                    if (i > 0) out.append(',')
                    quote(key, out)
                    out.append(':')
                    write(value[key], out, depth + 1)
                }
                out.append('}')
            }
            is List<*> -> {
                out.append('[')
                value.forEachIndexed { i, item ->
                    if (i > 0) out.append(',')
                    write(item, out, depth + 1)
                }
                out.append(']')
            }
            is Array<*> -> write(value.toList(), out, depth)
            else -> throw NotCanonical("not a JSON value: ${value::class.java.simpleName}")
        }
    }

    /** A string as JSON.stringify writes it (well-formed JSON.stringify, ES2019). */
    private fun quote(s: String, out: StringBuilder) {
        out.append('"')
        var i = 0
        while (i < s.length) {
            val c = s[i]
            when {
                c == '"' -> out.append("\\\"")
                c == '\\' -> out.append("\\\\")
                c == '\b' -> out.append("\\b")
                c == '\t' -> out.append("\\t")
                c == '\n' -> out.append("\\n")
                c == '\u000C' -> out.append("\\f")
                c == '\r' -> out.append("\\r")
                c < ' ' -> out.append("\\u00").append(hex2(c.code))
                Character.isHighSurrogate(c) -> {
                    if (i + 1 < s.length && Character.isLowSurrogate(s[i + 1])) {
                        out.append(c).append(s[i + 1])
                        i++
                    } else {
                        out.append("\\u").append(hex4(c.code))
                    }
                }
                Character.isLowSurrogate(c) -> out.append("\\u").append(hex4(c.code))
                else -> out.append(c)
            }
            i++
        }
        out.append('"')
    }

    private fun hex2(n: Int) = Integer.toHexString(n).padStart(2, '0')
    private fun hex4(n: Int) = Integer.toHexString(n).padStart(4, '0')

    /** Reads one JSON value. Throws [ParseError] on anything that is not exactly one JSON value. */
    fun parse(text: String): Any? {
        val reader = Reader(text)
        reader.space()
        val value = reader.value(0)
        reader.space()
        if (!reader.done()) throw ParseError("text after the value")
        return value
    }

    /** [parse], or null when the text is not JSON. */
    fun parseOrNull(text: String): Any? = try {
        parse(text)
    } catch (_: ParseError) {
        null
    }

    private class Reader(val s: String) {
        var i = 0

        fun done() = i >= s.length

        fun space() {
            while (i < s.length && (s[i] == ' ' || s[i] == '\n' || s[i] == '\r' || s[i] == '\t')) i++
        }

        fun value(depth: Int): Any? {
            if (depth > 64) throw ParseError("nested too deep")
            if (done()) throw ParseError("unexpected end")
            return when (val c = s[i]) {
                '{' -> obj(depth)
                '[' -> arr(depth)
                '"' -> str()
                't' -> word("true", true)
                'f' -> word("false", false)
                'n' -> word("null", null)
                else -> if (c == '-' || c in '0'..'9') num() else throw ParseError("unexpected '$c'")
            }
        }

        fun word(w: String, v: Any?): Any? {
            if (!s.startsWith(w, i)) throw ParseError("bad literal")
            i += w.length
            return v
        }

        fun obj(depth: Int): Map<String, Any?> {
            i++
            val map = LinkedHashMap<String, Any?>()
            space()
            if (i < s.length && s[i] == '}') { i++; return map }
            while (true) {
                space()
                if (done() || s[i] != '"') throw ParseError("expected a key")
                val key = str()
                space()
                if (done() || s[i] != ':') throw ParseError("expected ':'")
                i++
                space()
                map[key] = value(depth + 1)
                space()
                if (done()) throw ParseError("unexpected end")
                when (s[i]) {
                    ',' -> i++
                    '}' -> { i++; return map }
                    else -> throw ParseError("expected ',' or '}'")
                }
            }
        }

        fun arr(depth: Int): List<Any?> {
            i++
            val list = ArrayList<Any?>()
            space()
            if (i < s.length && s[i] == ']') { i++; return list }
            while (true) {
                space()
                list.add(value(depth + 1))
                space()
                if (done()) throw ParseError("unexpected end")
                when (s[i]) {
                    ',' -> i++
                    ']' -> { i++; return list }
                    else -> throw ParseError("expected ',' or ']'")
                }
            }
        }

        fun str(): String {
            i++
            val out = StringBuilder()
            while (true) {
                if (done()) throw ParseError("unterminated string")
                val c = s[i++]
                when {
                    c == '"' -> return out.toString()
                    c == '\\' -> {
                        if (done()) throw ParseError("bad escape")
                        when (val e = s[i++]) {
                            '"' -> out.append('"')
                            '\\' -> out.append('\\')
                            '/' -> out.append('/')
                            'b' -> out.append('\b')
                            'f' -> out.append('\u000C')
                            'n' -> out.append('\n')
                            'r' -> out.append('\r')
                            't' -> out.append('\t')
                            'u' -> {
                                if (i + 4 > s.length) throw ParseError("bad \\u escape")
                                val code = s.substring(i, i + 4).toIntOrNull(16) ?: throw ParseError("bad \\u escape")
                                out.append(code.toChar())
                                i += 4
                            }
                            else -> throw ParseError("bad escape '\\$e'")
                        }
                    }
                    c < ' ' -> throw ParseError("control character in string")
                    else -> out.append(c)
                }
            }
        }

        fun num(): Any {
            val start = i
            if (s[i] == '-') i++
            while (i < s.length && s[i] in '0'..'9') i++
            var whole = true
            if (i < s.length && s[i] == '.') { whole = false; i++; while (i < s.length && s[i] in '0'..'9') i++ }
            if (i < s.length && (s[i] == 'e' || s[i] == 'E')) {
                whole = false
                i++
                if (i < s.length && (s[i] == '+' || s[i] == '-')) i++
                while (i < s.length && s[i] in '0'..'9') i++
            }
            val text = s.substring(start, i)
            if (text == "-" || text.isEmpty()) throw ParseError("bad number")
            if (whole) text.toLongOrNull()?.let { return it }
            return text.toDoubleOrNull() ?: throw ParseError("bad number")
        }
    }
}

/** Small readers for parsed JSON, so message handlers stay short and never throw. */
@Suppress("UNCHECKED_CAST")
fun Any?.obj(): Map<String, Any?>? = this as? Map<String, Any?>

fun Map<String, Any?>.str(key: String): String? = this[key] as? String

fun Map<String, Any?>.long(key: String): Long? = when (val v = this[key]) {
    is Long -> v
    is Int -> v.toLong()
    is Double -> if (v == Math.floor(v) && !v.isInfinite()) v.toLong() else null
    else -> null
}

fun Map<String, Any?>.bool(key: String): Boolean? = this[key] as? Boolean

fun Map<String, Any?>.list(key: String): List<Any?>? = this[key] as? List<Any?>

fun Map<String, Any?>.strings(key: String): List<String> = list(key)?.filterIsInstance<String>() ?: emptyList()
