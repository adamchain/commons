import AppTrackingTransparency
import Capacitor
import FBSDKCoreKit
import UIKit

/// Meta app events. FacebookAppID and FacebookClientToken live in Info.plist.
enum MetaAppEvents {
    static var isConfigured: Bool {
        let appId = (Bundle.main.object(forInfoDictionaryKey: "FacebookAppID") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let token = (Bundle.main.object(forInfoDictionaryKey: "FacebookClientToken") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return appId.range(of: #"^\d{5,20}$"#, options: .regularExpression) != nil && !token.isEmpty
    }

    static func start(_ application: UIApplication, launchOptions: [UIApplication.LaunchOptionsKey: Any]?) {
        guard isConfigured else { return }
        Settings.shared.isAutoLogAppEventsEnabled = true
        Settings.shared.isAdvertiserIDCollectionEnabled = true
        ApplicationDelegate.shared.application(application, didFinishLaunchingWithOptions: launchOptions)
    }

    static func open(_ app: UIApplication, url: URL, options: [UIApplication.OpenURLOptionsKey: Any]) -> Bool {
        guard isConfigured else { return false }
        return ApplicationDelegate.shared.application(app, open: url, options: options)
    }

    static func becomeActive() {
        guard isConfigured else { return }
        ATTrackingManager.requestTrackingAuthorization { _ in
            AppEvents.shared.activateApp()
        }
    }

    static func logCompleteRegistration(eventId: String?) {
        guard isConfigured else { return }
        var params: [AppEvents.ParameterName: Any] = [
            .registrationMethod: "phone",
        ]
        // FBSDK 19 has no logEvent(_:parameters:eventId:). Meta matches this
        // app event to the Conversions API call by the event_id parameter.
        if let eventId, !eventId.isEmpty {
            params[AppEvents.ParameterName(rawValue: "event_id")] = eventId
        }
        AppEvents.shared.logEvent(.completedRegistration, parameters: params)
    }
}

@objc(MetaEventsPlugin)
public class MetaEventsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MetaEventsPlugin"
    public let jsName = "MetaEvents"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "logCompleteRegistration", returnType: CAPPluginReturnPromise),
    ]

    @objc func logCompleteRegistration(_ call: CAPPluginCall) {
        MetaAppEvents.logCompleteRegistration(eventId: call.getString("eventId"))
        call.resolve()
    }
}
