// Jarvis for Android: the native companion to Jarvis on the PC (docs/ANDROID_PLAN.md,
// docs/DEVICE_PROTOCOL.md). One app module.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "jarvis-android"
include(":app")
