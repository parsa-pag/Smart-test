# Keep WebView JavascriptInterface bridge methods intact if R8/ProGuard minification is enabled
-keepclassmembers class com.smarttestsheet.app.MainActivity$AndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes *Annotation*

# Keep BroadcastReceivers and AppWidgetProvider entry points declared in AndroidManifest.xml
-keep public class com.smarttestsheet.app.StudyReceiver
-keep public class com.smarttestsheet.app.BootReceiver
-keep public class com.smarttestsheet.app.SmartStudyWidgetProvider
