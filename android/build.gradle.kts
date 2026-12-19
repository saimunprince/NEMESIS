// Versions checked on 19 Dec 2026 against the Google and Maven Central indexes.
// AGP 9 compiles Kotlin itself ("built-in Kotlin"); the Kotlin plugin line below only pins the
// Kotlin version on the build classpath so the Compose compiler plugin matches it.
plugins {
    id("com.android.application") version "9.5.3" apply false
    id("org.jetbrains.kotlin.android") version "2.5.0" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.5.0" apply false
}
