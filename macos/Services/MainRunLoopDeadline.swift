import AppKit
import CoreFoundation

@MainActor
final class MainRunLoopDeadline<Value> {
    private var timer: Timer?
    private var completion: (@MainActor (Value) -> Void)?

    init(
        seconds: TimeInterval,
        onTimeout: @escaping @MainActor () -> Value,
        completion: @escaping @MainActor (Value) -> Void
    ) {
        self.completion = completion
        let timer = Timer(timeInterval: seconds, repeats: false) { [self] _ in
            MainActor.assumeIsolated {
                guard let completion = takeCompletion() else { return }
                completion(onTimeout())
            }
        }
        self.timer = timer
        // AppKit waits for an asynchronous termination reply in .modalPanel.
        RunLoop.main.add(timer, forMode: .default)
        RunLoop.main.add(timer, forMode: .modalPanel)
    }

    func resolve(_ value: Value) {
        takeCompletion()?(value)
    }

    private func takeCompletion() -> (@MainActor (Value) -> Void)? {
        let completion = self.completion
        self.completion = nil
        timer?.invalidate()
        timer = nil
        return completion
    }
}

@MainActor
final class WordQuitPreparation {
    struct Attempt {
        let token: Int
        let deadlineMilliseconds: Double
        fileprivate let expires: ContinuousClock.Instant
    }

    private var lastToken = 0
    private var active: Attempt?

    func accepts(_ token: Int) -> Bool {
        guard let active, active.token == token else { return false }
        return ContinuousClock.now < active.expires
    }

    func acceptsBridgeToken(_ value: Any) -> Bool {
        guard let active, let number = value as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue == Double(active.token) else { return false }
        return accepts(active.token)
    }

    func run(
        seconds: TimeInterval = 6,
        prepareToClose: (Attempt, @escaping @MainActor (Bool) -> Void) -> Void,
        invalidate: @escaping @MainActor (Int) -> Void,
        prepareDraft: @escaping (@escaping (Bool) -> Void) -> Void,
        timedOut: @escaping @MainActor () -> Void,
        reply: @escaping (Bool) -> Void
    ) {
        guard active == nil else { reply(false); return }
        lastToken += 1
        let attempt = Attempt(
            token: lastToken,
            deadlineMilliseconds: Date().addingTimeInterval(seconds).timeIntervalSince1970 * 1000,
            expires: ContinuousClock.now + .seconds(seconds)
        )
        active = attempt
        let deadline = MainRunLoopDeadline<Bool?>(seconds: seconds, onTimeout: { nil }) { saved in
            self.active = nil
            invalidate(attempt.token)
            if saved == true { prepareDraft(reply) }
            else {
                if saved == nil { timedOut() }
                reply(false)
            }
        }
        prepareToClose(attempt) { [weak self, weak deadline] saved in
            guard self?.accepts(attempt.token) == true else { return }
            deadline?.resolve(saved)
        }
    }
}
