import Capacitor
import UIKit

/// Hands a rendered Story card to Instagram. The card is placed on the
/// pasteboard and Instagram opens its Story editor. Nothing is saved to Photos.
@objc(InstagramStoryPlugin)
public class InstagramStoryPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "InstagramStoryPlugin"
    public let jsName = "InstagramStory"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
    ]

    @objc func share(_ call: CAPPluginCall) {
        guard let raw = call.getString("image"), !raw.isEmpty else {
            call.reject("Missing story card")
            return
        }
        let base64 = raw.contains(",") ? String(raw.split(separator: ",").last ?? "") : raw
        guard let data = Data(base64Encoded: base64) else {
            call.reject("Couldn't read the story card")
            return
        }
        let appId = (Bundle.main.object(forInfoDictionaryKey: "FacebookAppID") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !appId.isEmpty,
              let url = URL(string: "instagram-stories://share?source_application=\(appId)") else {
            call.reject("Instagram sharing isn't set up")
            return
        }
        guard UIApplication.shared.canOpenURL(url) else {
            call.reject("Instagram isn't installed")
            return
        }

        var item: [String: Any] = [
            "com.instagram.sharedSticker.backgroundImage": data,
        ]
        if let link = call.getString("url"), !link.isEmpty {
            // Instagram documents the background image only. These keys are
            // what the Stories share intent has accepted for a link; Instagram
            // may still ignore them and open the editor with the card alone.
            item["com.instagram.sharedSticker.contentURL"] = link
            item["com.instagram.sharedSticker.linkURL"] = link
            item["com.instagram.sharedSticker.linkText"] = "View plan"
        }
        UIPasteboard.general.setItems(
            [item],
            options: [.expirationDate: Date().addingTimeInterval(60 * 5)]
        )
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened {
                    call.resolve()
                } else {
                    call.reject("Couldn't open Instagram")
                }
            }
        }
    }
}
