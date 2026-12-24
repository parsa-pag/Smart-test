plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    alias(libs.plugins.secrets)
}

android {
    namespace = "com.smarttestsheet.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.smarttestsheet.app2"
        minSdk = 26
        targetSdk = 35
        versionCode = System.getenv("APP_VERSION_CODE")?.toIntOrNull() ?: 8
        versionName = System.getenv("APP_VERSION_NAME")?.takeIf { it.isNotBlank() } ?: "5.3"

        buildConfigField("String", "GITHUB_REPO_OWNER", "\"parsa-pag\"")
        buildConfigField("String", "GITHUB_REPO_NAME", "\"Smart-test\"")
        buildConfigField("String", "GITHUB_DATA_BRANCH", "\"main\"")
        buildConfigField("String", "GITHUB_USERS_DIR", "\"community_users\"")
    }

    buildFeatures {
        buildConfig = true
    }

    splits {
        abi {
            isEnable = false
        }
    }

    // Do not remove or modify these signingConfigs. They are necessary for building, installing,
    // and updating Android apps in AI Studio.
    signingConfigs {
        create("release") {
            val keystorePath = System.getenv("KEYSTORE_PATH") ?: "${rootDir}/my-upload-key.jks"
            val ksFile = file(keystorePath)
            val envStorePass = System.getenv("STORE_PASSWORD")
            val envKeyPass = System.getenv("KEY_PASSWORD")
            if (ksFile.exists() && !envStorePass.isNullOrEmpty() && !envKeyPass.isNullOrEmpty()) {
                storeFile = ksFile
                storePassword = envStorePass
                keyAlias = "upload"
                keyPassword = envKeyPass
            } else {
                storeFile = file("${rootDir}/debug.keystore")
                storePassword = "android"
                keyAlias = "androiddebugkey"
                keyPassword = "android"
            }
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
        }
        create("debugConfig") {
            storeFile = file("${rootDir}/debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
        }
    }

    buildTypes {
        release {
            isCrunchPngs = false
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            // Do not remove or modify this signingConfig assignment. It is necessary for Android apps in
            // AI Studio.
            signingConfig = signingConfigs.getByName("release")
        }
        debug {
            // Do not remove or modify this signingConfig assignment. It is necessary for Android apps in
            // AI Studio.
            signingConfig = signingConfigs.getByName("debugConfig")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }

    dependenciesInfo {
        includeInApk = false
        includeInBundle = true
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
        unitTests.all {
            // Prevent Robolectric's MavenArtifactFetcher (bare HttpURLConnection) from hanging indefinitely.
            it.systemProperty("sun.net.client.defaultConnectTimeout", "30000")
            it.systemProperty("sun.net.client.defaultReadTimeout", "120000")
        }
    }
}

tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
    exclude("**/com/example/**")
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("com.google.ai.edge.litertlm:litertlm-android:0.18.0")
    implementation(libs.kotlinx.coroutines.android)
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.core)
}

secrets {
    propertiesFileName = ".env"
    defaultPropertiesFileName = ".env.example"
}
