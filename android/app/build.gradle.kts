// The Jarvis companion app. Kotlin and Jetpack Compose; the device protocol lives in
// com.jarvis.companion.protocol and is plain Kotlin, so its JVM unit tests need no phone.
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.jarvis.companion"
    // Compose 1.13 (BOM 2026.12.00) needs API 37.1 or later to compile against.
    compileSdk {
        version = release(37) {
            minorApiLevel = 2
        }
    }

    defaultConfig {
        // Own id (docs/ANDROID_PLAN.md section 7), in line with the desktop's com.jarvis.desktop.
        applicationId = "com.jarvis.companion"
        // Android 8.0: java.util.Base64, Keystore EC signing and notification channels are all there.
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"

        // Screen sharing (MediaProjection) is not built: the PC side of protocol v1 has nowhere to
        // receive a phone's screen. Nothing reads this flag yet; it stays off until both sides exist.
        buildConfigField("boolean", "SCREEN_SHARE", "false")
        // Typed messages to Jarvis (proposed request kind "say"): a protocol v1 PC does not take
        // them, so the message box stays hidden. Turn on only together with a PC that does.
        buildConfigField("boolean", "TYPED_CHAT", "false")

        ndk {
            // The WebRTC library ships native code per ABI; these cover real phones and the emulator.
            abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }
    }

    buildTypes {
        release {
            // No release is made (the project stays private); this only keeps the release type sane.
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources.excludes += setOf("META-INF/AL2.0", "META-INF/LGPL2.1")
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.12.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui-tooling-preview")
    debugImplementation("androidx.compose.ui:ui-tooling")

    implementation("androidx.core:core-ktx:1.20.0")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")

    // Account sign-in (REST) and the realtime channel (WebSocket). Apache-2.0.
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    // WebRTC for the voice call and the photo data channel. BSD-3-Clause, github.com/webrtc-sdk/android.
    implementation("io.github.webrtc-sdk:android:150.7871.10")
    // Scanning the PC's QR code with Google Play services' own scanner screen: this app gets the
    // text only and needs no camera permission. Google Play services terms (not open source).
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    // The scanner brings androidx.fragment 1.0.0, whose activity results are broken (lint
    // InvalidFragmentVersionForActivityResult); a current one replaces it.
    implementation("androidx.fragment:fragment:1.9.2")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.11.0")
}
