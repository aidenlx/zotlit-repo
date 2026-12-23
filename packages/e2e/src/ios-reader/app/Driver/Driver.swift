import XCTest

struct Point: Decodable {
  let x: Double
  let y: Double
}

/// The JSON of `DriverRequest` in ios-reader.ts.
enum Request: Decodable {
  case tap(at: Point)
  case doubleTap(at: Point)
  case press(at: Point, seconds: Double)
  case drag(from: Point, to: Point, pressSeconds: Double, speed: Double)
  case pinch(scale: Double)
  case screenshot
  case quit
}

struct Command: Decodable {
  let id: String
  let request: Request
}

struct Answer: Encodable {
  let value: Data?
}

/// One test that performs the requests of the whole run. A gesture that XCUITest cannot perform ends it, and so do `quit` and the end of the server.
final class Driver: XCTestCase {
  private let origin = URL(string: ProcessInfo.processInfo.environment["ORIGIN"]!)!

  @MainActor func testDrive() throws {
    let app = XCUIApplication()
    app.launchEnvironment["ORIGIN"] = origin.absoluteString
    app.launch()
    while true {
      let body = try send(URLRequest(url: origin.appending(path: "poll/driver")))
      if body.isEmpty { continue }
      let command = try JSONDecoder().decode(Command.self, from: body)
      var answer = URLRequest(url: origin.appending(path: "answer/\(command.id)"))
      answer.httpMethod = "POST"
      answer.httpBody = try JSONEncoder().encode(
        Answer(value: perform(command.request, in: app)))
      _ = try send(answer)
      if case .quit = command.request { return }
    }
  }

  /// Waits for the response. XCTest writes the reason of a failed gesture only in a synchronous test: an async one crashes.
  private func send(_ request: URLRequest) throws -> Data {
    let done = DispatchSemaphore(value: 0)
    nonisolated(unsafe) var result: Result<Data, Error> = .success(Data())
    URLSession.shared.dataTask(with: request) { body, _, error in
      result = error.map(Result.failure) ?? .success(body ?? Data())
      done.signal()
    }.resume()
    done.wait()
    return try result.get()
  }

  /// Gives the PNG of a screenshot, and nothing for the other requests.
  @MainActor private func perform(_ request: Request, in app: XCUIApplication) -> Data? {
    func at(_ point: Point) -> XCUICoordinate {
      app.coordinate(withNormalizedOffset: .zero)
        .withOffset(CGVector(dx: point.x, dy: point.y))
    }
    switch request {
    case .tap(let point): at(point).tap()
    case .doubleTap(let point): at(point).doubleTap()
    case .press(let point, let seconds): at(point).press(forDuration: seconds)
    case .drag(let from, let to, let pressSeconds, let speed):
      at(from).press(
        forDuration: pressSeconds, thenDragTo: at(to),
        withVelocity: XCUIGestureVelocity(speed), thenHoldForDuration: 0.3)
    case .pinch(let scale):
      app.otherElements["pinch-area"].pinch(withScale: scale, velocity: scale < 1 ? -1 : 1)
    case .screenshot:
      return XCUIScreen.main.screenshot().pngRepresentation
    case .quit: break
    }
    return nil
  }
}
