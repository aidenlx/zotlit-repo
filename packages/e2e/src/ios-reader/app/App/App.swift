import Capacitor
import UIKit

@main class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene, willConnectTo _: UISceneSession, options _: UIScene.ConnectionOptions
  ) {
    guard let scene = scene as? UIWindowScene else { return }
    let window = UIWindow(windowScene: scene)
    window.rootViewController = ReaderViewController()
    window.makeKeyAndVisible()
    window.addSubview(pinchArea(in: window.bounds))
    self.window = window
  }

  /// XCUITest starts the fingers of a shrinking pinch near the corners of an element. In this element they start clear of the status bar and of the lower edge of the screen.
  private func pinchArea(in bounds: CGRect) -> UIView {
    let area = UIView(frame: bounds.insetBy(dx: 0, dy: 100))
    area.isUserInteractionEnabled = false
    area.isAccessibilityElement = true
    area.accessibilityIdentifier = "pinch-area"
    return area
  }
}

final class ReaderViewController: CAPBridgeViewController {
  override func instanceDescriptor() -> InstanceDescriptor {
    let descriptor = super.instanceDescriptor()
    descriptor.serverURL = ProcessInfo.processInfo.environment["ORIGIN"]! + "/?load=0"
    return descriptor
  }
}
