import UIKit
import AVFoundation
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Machina listens (the microphone) and plays (songs from the phone) at the same time, and
        // must not stop music another app is playing: play-and-record, mixed with others, out of
        // the speaker rather than the earpiece, and not silenced by the ring switch.
        do {
            try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker, .allowBluetoothA2DP])
        } catch {
            print("Machina: audio session not configured: \(error)")
        }
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
    }

    func applicationWillTerminate(_ application: UIApplication) {
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

/// Capacitor's web view, edge to edge: no status bar, and the home indicator fades away while
/// the world plays.
class MachinaViewController: CAPBridgeViewController {

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(MachinaPlugin())
    }

    override var prefersStatusBarHidden: Bool {
        return true
    }

    override var prefersHomeIndicatorAutoHidden: Bool {
        return true
    }
}

/// The same plugin the Android app has (MachinaPlugin.java). iOS lets no app hear what other apps
/// play, so "This phone" is reported as unavailable and the web app does not offer it.
@objc(MachinaPlugin)
public class MachinaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MachinaPlugin"
    public let jsName = "Machina"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setKeepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startSystemAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopSystemAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "settingsSaved", returnType: CAPPluginReturnPromise)
    ]

    @objc func getInfo(_ call: CAPPluginCall) {
        call.resolve([
            "sdk": 0,
            "systemAudio": false,
            "systemAudioWhy": "iPhone and iPad keep other apps' sound to themselves. Use The room or My music.",
            "keepAwake": true
        ])
    }

    @objc func setKeepAwake(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? true
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
            call.resolve()
        }
    }

    @objc func startSystemAudio(_ call: CAPPluginCall) {
        call.unavailable("iOS does not let apps hear what other apps play.")
    }

    @objc func stopSystemAudio(_ call: CAPPluginCall) {
        call.resolve()
    }

    // Android passes saved settings to its live wallpaper; an iPhone has none to tell.
    @objc func settingsSaved(_ call: CAPPluginCall) {
        call.resolve()
    }
}
