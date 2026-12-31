import Foundation
import Security
@testable import SystemCore
import XCTest

/// Choosing OpenRouter for Explain and the send preview (SET-160), with the Keychain double and the `URLProtocol` stub
/// of `OpenRouterTests`, never the network or the real Keychain: OpenRouter chosen only while its key is stored; the
/// choice set back, with a notice, by every latest check that finds it cannot be used (SET-165); the first request of the session sent
/// only once its preview is confirmed, with exactly the body shown; and the work in flight ended by a provider change,
/// Add Key or Remove Key, and Send folder names.
@MainActor
final class OpenRouterExplainTests: XCTestCase {
    private static let key = "sk-or-v1-" + String(repeating: "0123456789abcdef", count: 4)
    private static let answer = #"{"summary":"A sync agent.","whatItIs":"It syncs files.","removalSafety":"review","howToRemove":"Quit it.","confidence":"medium","suggestedOrigin":null}"#
    private let redactor = ExplainRedactor(homes: ["/Users/jdoe"], accountNames: ["jdoe"], sendFolderNames: false,
                                           key: Array(repeating: 7, count: 32))

    override func setUp() {
        super.setUp()
        StubProtocol.reset()
    }

    // MARK: Not offered

    func testWithoutTheAccountNothingOffersOrNamesOpenRouter() {
        XCTAssertFalse(AIProviderChoice.offersOpenRouter)
        XCTAssertEqual(AIProviderChoice.offered, [.none, .appleIntelligence])
        // A choice kept from a build that offered it runs on this Mac, and nothing asks for a key.
        let defaults = defaults()
        defaults.set("openRouter", forKey: ExplainCenter.choiceKey)
        let center = ExplainCenter(defaults: defaults, redactor: redactor, provider: { _ in nil })
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertNil(center.notice)
    }

    // MARK: Choosing OpenRouter

    func testOpenRouterCanBeChosenOnlyWhileItsKeyIsStored() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain, key: nil)
        let center = center(defaults, account)
        XCTAssertFalse(center.canChoose(.openRouter))
        XCTAssertFalse(center.choose(.openRouter), "no key stored")
        XCTAssertEqual(center.choice, .none)
        XCTAssertNil(defaults.string(forKey: ExplainCenter.choiceKey))

        await account.addKey(Self.key)
        XCTAssertTrue(center.canChoose(.openRouter))
        XCTAssertTrue(center.choose(.openRouter))
        XCTAssertEqual(center.choice, .openRouter)
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "openRouter")
        await center.refreshAvailability()
        XCTAssertEqual(center.availability, .availableOnOpenRouter)

        // Without the account, OpenRouter is not offered.
        let bare = ExplainCenter(defaults: self.defaults(), redactor: redactor, provider: { _ in nil })
        XCTAssertFalse(bare.choose(.openRouter))
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    func testRemovingTheKeySetsTheChoiceBackAndSaysWhy() async throws {
        let defaults = defaults()
        let account = await account(defaults, keychain: FakeKeychain())
        let center = center(defaults, account)
        XCTAssertTrue(center.choose(.openRouter))
        await account.removeKey()
        XCTAssertEqual(center.choice, .appleIntelligence, "never left on a provider that cannot run")
        XCTAssertEqual(center.notice, ExplainCenter.notice(.noKey))
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "appleIntelligence", "stored as shown")
        XCTAssertFalse(center.choose(.openRouter))

        // Choosing a provider clears the notice.
        center.choose(.none)
        XCTAssertNil(center.notice)
    }

    func testAKeychainThatDoesNotAnswerWhetherAKeyIsStoredSetsTheChoiceBack() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        XCTAssertTrue(center.choose(.openRouter))
        keychain.failure = errSecInteractionNotAllowed
        await account.refreshKey()
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(center.notice, ExplainCenter.notice(.keyUnreadable))
        XCTAssertFalse(center.canChoose(.openRouter), "not while whether a key is stored is unknown")

        // Once it answers again, OpenRouter can be chosen again, but is not chosen for the user.
        keychain.failure = nil
        await account.refreshKey()
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertTrue(center.choose(.openRouter))
    }

    /// Settings says why OpenRouter cannot be chosen as it is, not only that a key must be stored: a key that Settings
    /// still shows as stored is being changed, or the Keychain has not said whether it is stored.
    func testSettingsSaysWhyOpenRouterCannotBeChosen() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = launching(defaults, keychain: keychain)
        let center = center(defaults, account)
        XCTAssertEqual(center.openRouterUnavailableReason, ExplainCenter.waitsForKeychain, "not read yet")
        await account.refreshKey()
        XCTAssertEqual(center.openRouterUnavailableReason, ExplainCenter.waitsForKey)

        await account.addKey(Self.key)
        XCTAssertNil(center.openRouterUnavailableReason)
        keychain.holdsOtherCalls = true
        let removing = Task { await account.removeKey() }
        try await until { keychain.heldOtherCalls == 1 }
        XCTAssertTrue(account.hasKey, "still shown as stored")
        XCTAssertEqual(center.openRouterUnavailableReason, ExplainCenter.waitsForKeyChange)
        keychain.holdsOtherCalls = false
        keychain.releaseOtherCall()
        await removing.value
        XCTAssertEqual(center.openRouterUnavailableReason, ExplainCenter.waitsForKey)

        await account.addKey(Self.key)
        keychain.failure = errSecInteractionNotAllowed
        await account.refreshKey()
        XCTAssertTrue(account.hasKey, "still shown as stored")
        XCTAssertEqual(center.openRouterUnavailableReason, ExplainCenter.waitsForKeychain)
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    func testAStoredChoiceOfOpenRouterFollowsTheFirstReadOfWhetherAKeyIsStored() async throws {
        // A key stored: kept.
        let kept = defaults()
        kept.set("openRouter", forKey: ExplainCenter.choiceKey)
        let keychain = FakeKeychain()
        try OpenRouterKeyStore(items: keychain).save(Self.key)
        let account = launching(kept, keychain: keychain)
        let center = center(kept, account)
        XCTAssertEqual(center.choice, .openRouter, "kept until the launch read answers")
        await account.refreshKey()
        XCTAssertEqual(center.choice, .openRouter)
        XCTAssertNil(center.notice)

        // No key stored: set back, and stored so.
        let gone = defaults()
        gone.set("openRouter", forKey: ExplainCenter.choiceKey)
        let empty = launching(gone, keychain: FakeKeychain())
        let setBack = self.center(gone, empty)
        await empty.refreshKey()
        XCTAssertEqual(setBack.choice, .appleIntelligence)
        XCTAssertEqual(setBack.notice, ExplainCenter.notice(.noKey))
        XCTAssertEqual(self.center(gone, empty).choice, .appleIntelligence, "the next launch shows what was shown")

        // The Keychain failing at launch: set back too.
        let failing = defaults()
        failing.set("openRouter", forKey: ExplainCenter.choiceKey)
        let locked = FakeKeychain()
        try OpenRouterKeyStore(items: locked).save(Self.key)
        locked.failure = errSecInteractionNotAllowed
        let unread = launching(failing, keychain: locked)
        let unreadCenter = self.center(failing, unread)
        await unread.refreshKey()
        XCTAssertEqual(unreadCenter.choice, .appleIntelligence)
        XCTAssertEqual(failing.string(forKey: ExplainCenter.choiceKey), "appleIntelligence")

        // Without the account, or with no key known to be stored when it is made, it starts set back.
        let bare = defaults()
        bare.set("openRouter", forKey: ExplainCenter.choiceKey)
        XCTAssertEqual(ExplainCenter(defaults: bare, redactor: redactor, provider: { _ in nil }).choice, .appleIntelligence)
        gone.set("openRouter", forKey: ExplainCenter.choiceKey)
        let late = self.center(gone, empty)
        XCTAssertEqual(late.choice, .appleIntelligence)
        XCTAssertEqual(late.notice, ExplainCenter.notice(.noKey))
        XCTAssertEqual(gone.string(forKey: ExplainCenter.choiceKey), "appleIntelligence")
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    func testAModelIDThatHeldTheKeyOrCouldNotBeCheckedSetsTheChoiceBack() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        XCTAssertTrue(center.choose(.openRouter))
        account.model = "x/\(Self.key)"
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(center.notice, ExplainCenter.notice(.modelHeldKey))

        XCTAssertTrue(center.choose(.openRouter))
        keychain.failure = errSecInteractionNotAllowed
        account.model = "anthropic/claude-sonnet-4"
        await account.modelChecked()
        XCTAssertEqual(account.modelError, OpenRouterAccount.modelUncheckedMessage)
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(center.notice, ExplainCenter.notice(.modelUnchecked))

        // A model ID that is not one uses openrouter/auto: OpenRouter still runs, so the choice stays.
        keychain.failure = nil
        await account.refreshKey()
        XCTAssertTrue(center.choose(.openRouter))
        account.model = "not a model"
        await account.modelChecked()
        XCTAssertEqual(center.choice, .openRouter)
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    func testOpenRouterSayingNoKeyIsStoredSetsTheChoiceBackAndSendsNothing() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        XCTAssertTrue(center.choose(.openRouter))
        // Removed outside System, after the account last read it.
        try OpenRouterKeyStore(items: keychain).remove()
        await center.explain(ExplainKey("process:1")) { _ in self.request() }
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(center.notice, ExplainCenter.notice(.noKey))
        XCTAssertTrue(StubProtocol.requests.isEmpty)
        try await until { !account.hasKey }
    }

    /// OpenRouter answers whether it is available from the Keychain alone, so a read that does not answer in time, for
    /// Settings or as a request is about to be built, is the Keychain not answering: the choice is set back, stored so,
    /// with the reason, and nothing is previewed or sent.
    func testAnOpenRouterAvailabilityReadThatDoesNotAnswerInTimeSetsTheChoiceBack() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = ExplainCenter(defaults: defaults, redactor: redactor, openRouter: account,
                                   availabilityTimeout: .milliseconds(200))
        XCTAssertTrue(center.choose(.openRouter))

        // Settings: whether a key is stored is held past the timeout.
        keychain.holdsOtherCalls = true
        await center.refreshAvailability()
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "appleIntelligence", "stored as shown")
        XCTAssertEqual(center.notice, ExplainCenter.notice(.keyUnreadable))
        keychain.holdsOtherCalls = false
        keychain.releaseOtherCall()

        // Explain: the read of the key that checks the model ID before the preview is held past the timeout.
        XCTAssertTrue(center.choose(.openRouter), "the key is still shown as stored")
        let item = ExplainKey("process:1")
        keychain.holdsDataReads = true
        await center.explain(item) { _ in self.request() }
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "appleIntelligence")
        XCTAssertEqual(center.notice, ExplainCenter.notice(.keyUnreadable))
        keychain.holdsDataReads = false
        keychain.releaseDataRead()
        XCTAssertTrue(center.choose(.openRouter))
        XCTAssertEqual(center.state(for: item), .idle, "never previewed, and no failure kept")
        XCTAssertNil(center.sentText(for: item))
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    /// Only the latest OpenRouter read, not cancelled, that does not answer in time sets the choice back; the on-device
    /// provider not answering in time keeps its choice.
    func testOnlyTheLatestOpenRouterReadNotAnsweringInTimeSetsTheChoiceBack() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let silent = FakeProvider()
        silent.availabilityGate = AnswerGate()
        let center = ExplainCenter(defaults: defaults, redactor: redactor, openRouter: account, provider: {
            $0 == .appleIntelligence ? silent : ExplainCenter.liveProvider($0, openRouter: account)
        }, availabilityTimeout: .milliseconds(300))

        center.choose(.appleIntelligence)
        await center.refreshAvailability()
        XCTAssertEqual(center.availabilityStatus, .noAnswer(seconds: 0))
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertNil(center.notice)
        silent.availabilityGate?.open()

        // Cancelled, as when Settings closes: not set back.
        XCTAssertTrue(center.choose(.openRouter))
        keychain.holdsOtherCalls = true
        let cancelled = Task { await center.refreshAvailability() }
        try await until { keychain.heldOtherCalls == 1 }
        cancelled.cancel()
        await cancelled.value
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(center.choice, .openRouter)
        XCTAssertNil(center.notice)

        // Overtaken by a later read that answers before it would time out: not set back.
        let overtaken = Task { await center.refreshAvailability() }
        try await until { keychain.heldOtherCalls == 2 }
        keychain.holdsOtherCalls = false
        await center.refreshAvailability()
        XCTAssertEqual(center.availability, .availableOnOpenRouter)
        await overtaken.value
        XCTAssertEqual(center.choice, .openRouter)
        XCTAssertEqual(center.availability, .availableOnOpenRouter, "the newer read is kept")
        XCTAssertNil(center.notice)
        keychain.releaseOtherCall()
        keychain.releaseOtherCall()
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    /// An OpenRouter read that a later one overtook, which then finds the key unreadable, sets nothing back: the
    /// newer read, an Explain whose preview is shown or Settings', stands, and only the overtaken request ends, unsent,
    /// saying so without claiming a set-back. The latest read finding it unreadable still sets the choice back.
    func testAnOvertakenOpenRouterReadThatFindsTheKeyUnreadableSetsNothingBack() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        XCTAssertTrue(center.choose(.openRouter))
        let first = ExplainKey("process:1"), second = ExplainKey("process:2"), third = ExplainKey("process:3")

        /// Explains `item` with its read of the key failing, held until `overtake` has run.
        func overtaken(_ item: ExplainKey, by overtake: () async throws -> Void) async throws {
            keychain.failure = errSecInteractionNotAllowed
            keychain.holdsDataReads = true
            let held = Task { await center.explain(item) { _ in self.request() } }
            try await until { keychain.heldDataReads == 1 }
            keychain.holdsDataReads = false
            keychain.failure = nil
            try await overtake()
            keychain.releaseDataRead()
            await held.value
            XCTAssertEqual(center.choice, .openRouter)
            XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "openRouter", "stored as shown")
            XCTAssertNil(center.notice)
            XCTAssertEqual(center.state(for: item), .failed(try XCTUnwrap(ExplainCenter.overtaken(.openRouterKeyUnreadable)),
                                                            request()), "only its own item ends")
            XCTAssertNil(center.sentText(for: item))
            XCTAssertEqual(center.availability, .availableOnOpenRouter, "the newer read is shown")
        }

        // Overtaken by another item's Explain, which read the key and shows its preview.
        var preview: SendPreview?
        try await overtaken(first) {
            await center.explain(second) { _ in self.request("backupd") }
            preview = try XCTUnwrap(confirming(center, second))
        }
        XCTAssertEqual(confirming(center, second), preview, "the newer preview is kept")
        XCTAssertTrue(StubProtocol.requests.isEmpty)
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        await center.confirmSend(second)
        XCTAssertEqual(StubProtocol.requests.map(\.body), [try XCTUnwrap(preview).body])

        // Overtaken by Settings' read, which found the key stored.
        try await overtaken(third) { await center.refreshAvailability() }
        XCTAssertEqual(StubProtocol.requests.count, 1)

        // The latest read finding the key unreadable sets the choice back.
        keychain.failure = errSecInteractionNotAllowed
        await center.explain(third) { _ in self.request() }
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "appleIntelligence")
        XCTAssertEqual(center.notice, ExplainCenter.notice(.keyUnreadable))
        XCTAssertEqual(StubProtocol.requests.count, 1)
    }

    /// A read overtaken by Settings' read, which then finds the model ID holds the key stored now, sets nothing back
    /// and clears nothing, so its item says only that nothing was sent, never that the model ID was cleared or to
    /// choose OpenRouter again; the latest read finding it does both.
    func testAnOvertakenOpenRouterReadThatFindsTheModelIDHoldsTheKeyClaimsNoClear() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        let other = "tok-0123456789abcdef"
        account.model = "acme/\(other)"
        await account.modelChecked()
        XCTAssertTrue(center.choose(.openRouter))
        try OpenRouterKeyStore(items: keychain).save(other)
        let item = ExplainKey("process:1")

        keychain.holdsDataReads = true
        let held = Task { await center.explain(item) { _ in self.request() } }
        try await until { keychain.heldDataReads == 1 }
        keychain.holdsDataReads = false
        await center.refreshAvailability()
        XCTAssertEqual(center.availability, .availableOnOpenRouter)
        keychain.releaseDataRead()
        await held.value
        XCTAssertEqual(center.choice, .openRouter)
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "openRouter", "stored as shown")
        XCTAssertNil(center.notice)
        XCTAssertEqual(account.checkedModel, "acme/\(other)", "not cleared by an overtaken read")
        let message = try XCTUnwrap(ExplainCenter.overtaken(.openRouterModelHeldKey))
        XCTAssertEqual(center.state(for: item), .failed(message, request()))
        XCTAssertFalse(message.contains("cleared"), message)
        XCTAssertFalse(message.contains("Choose OpenRouter again"), message)
        XCTAssertNil(center.sentText(for: item))
        XCTAssertEqual(center.availability, .availableOnOpenRouter, "the newer read is shown")

        // Asked again, the latest read sets the choice back and clears the model ID.
        await center.explain(item) { _ in self.request() }
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "appleIntelligence")
        XCTAssertEqual(center.notice, ExplainCenter.notice(.modelHeldKey))
        XCTAssertEqual(account.checkedModel, "")
        XCTAssertTrue(StubProtocol.requests.isEmpty, "nothing sent with the key in the body")
    }

    /// A confirmed request whose key read, as it is sent, fails after a later check began (SET-165) sets nothing back:
    /// the newer check, Settings' read or another item's Explain whose preview is shown, stands, and only the overtaken
    /// request ends, unsent, saying so without claiming a set-back; the key is not read again for Settings. An
    /// availability read overtaken by a send's key read sets nothing back either, and the latest send-time refusal still
    /// sets the choice back.
    func testAnOvertakenKeyReadAsARequestIsSentSetsNothingBack() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        XCTAssertTrue(center.choose(.openRouter))
        let first = ExplainKey("process:1"), second = ExplainKey("process:2"), third = ExplainKey("process:3")
        let fourth = ExplainKey("process:4"), fifth = ExplainKey("process:5")

        /// Confirms `item`'s preview with the key read as it is sent failing, held until `overtake` has run.
        func overtaken(_ item: ExplainKey, by overtake: () async throws -> Void) async throws {
            await center.explain(item) { _ in self.request() }
            let preview = try XCTUnwrap(confirming(center, item))
            let sent = StubProtocol.requests.count
            keychain.failure = errSecInteractionNotAllowed
            keychain.holdsDataReads = true
            let held = Task { await center.confirmSend(item) }
            try await until { keychain.heldDataReads == 1 }
            keychain.holdsDataReads = false
            keychain.failure = nil
            try await overtake()
            let calls = keychain.otherCalls
            keychain.releaseDataRead()
            await held.value
            let rereads = await rereads(since: calls, keychain, account)
            XCTAssertEqual(rereads, 0, "whether a key is stored is not read again")
            XCTAssertEqual(center.choice, .openRouter)
            XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "openRouter", "stored as shown")
            XCTAssertNil(center.notice)
            XCTAssertEqual(center.state(for: item), .failed(try XCTUnwrap(ExplainCenter.overtaken(.openRouterKeyUnreadable)),
                                                            preview.request), "only its own item ends")
            XCTAssertNil(center.sentText(for: item))
            XCTAssertFalse(center.sendConfirmed)
            XCTAssertEqual(StubProtocol.requests.count, sent, "nothing sent")
        }

        // Overtaken by Settings' read, which found the key stored.
        try await overtaken(first) { await center.refreshAvailability() }
        XCTAssertEqual(center.availability, .availableOnOpenRouter, "the newer read is shown")

        // Overtaken by another item's Explain, which read the key and shows its preview.
        var preview: SendPreview?
        try await overtaken(second) {
            await center.explain(third) { _ in self.request("backupd") }
            preview = try XCTUnwrap(confirming(center, third))
        }
        XCTAssertEqual(confirming(center, third), preview, "the newer preview is kept")
        XCTAssertTrue(StubProtocol.requests.isEmpty)

        // An Explain whose availability read fails after that preview's key read began, as it is sent, sets nothing
        // back, and the preview's exact body is sent.
        keychain.failure = errSecInteractionNotAllowed
        keychain.holdsDataReads = true
        let read = Task { await center.explain(fourth) { _ in self.request() } }
        try await until { keychain.heldDataReads == 1 }
        keychain.holdsDataReads = false
        keychain.failure = nil
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        await center.confirmSend(third)
        XCTAssertEqual(StubProtocol.requests.map(\.body), [try XCTUnwrap(preview).body])
        keychain.releaseDataRead()
        await read.value
        XCTAssertEqual(center.choice, .openRouter)
        XCTAssertNil(center.notice)
        XCTAssertEqual(center.state(for: fourth), .failed(try XCTUnwrap(ExplainCenter.overtaken(.openRouterKeyUnreadable)),
                                                          request()))
        XCTAssertNil(center.availabilityStatus, "not shown as unusable while OpenRouter stays chosen")
        guard case .explained = center.state(for: third) else { return XCTFail("\(center.state(for: third))") }

        // The latest check, a key read as a request is sent that fails, sets the choice back.
        keychain.holdsDataReads = true
        let latest = Task { await center.explain(fifth) { _ in self.request() } }
        try await until { keychain.heldDataReads == 1 }
        keychain.holdsDataReads = false
        keychain.failure = errSecInteractionNotAllowed
        keychain.releaseDataRead()
        await latest.value
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "appleIntelligence")
        XCTAssertEqual(center.notice, ExplainCenter.notice(.keyUnreadable))
        XCTAssertEqual(StubProtocol.requests.count, 1)
    }

    /// A confirmed request whose key read, as it is sent, finds no key after a later check began sets nothing back
    /// either, whether that check is Settings' read or another item's confirmed request, which is sent: only the
    /// overtaken request ends, unsent, and whether a key is stored is not read again.
    func testAnOvertakenRefusalAsARequestIsSentThatFindsNoKeySetsNothingBack() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        XCTAssertTrue(center.choose(.openRouter))
        let first = ExplainKey("process:1"), second = ExplainKey("process:2"), third = ExplainKey("process:3")
        await center.explain(first) { _ in self.request() }
        await center.explain(second) { _ in self.request() }
        await center.explain(third) { _ in self.request("backupd") }
        let preview = try XCTUnwrap(confirming(center, third))

        /// Confirms `item`'s preview with the key, removed outside System, read as it is sent, held until it is stored
        /// again and `overtake` has run.
        func overtaken(_ item: ExplainKey, by overtake: () async throws -> Void) async throws {
            let shown = try XCTUnwrap(confirming(center, item))
            try OpenRouterKeyStore(items: keychain).remove()
            keychain.holdsDataReads = true
            let held = Task { await center.confirmSend(item) }
            try await until { keychain.heldDataReads == 1 }
            keychain.holdsDataReads = false
            try OpenRouterKeyStore(items: keychain).save(Self.key)
            try await overtake()
            let calls = keychain.otherCalls
            keychain.releaseDataRead()
            await held.value
            let rereads = await rereads(since: calls, keychain, account)
            XCTAssertEqual(rereads, 0, "whether a key is stored is not read again")
            XCTAssertEqual(center.choice, .openRouter)
            XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "openRouter", "stored as shown")
            XCTAssertNil(center.notice)
            XCTAssertEqual(center.state(for: item), .failed(try XCTUnwrap(ExplainCenter.overtaken(.noOpenRouterKey)),
                                                            shown.request), "only its own item ends")
            XCTAssertNil(center.sentText(for: item))
        }

        // Overtaken by Settings' read, which found the key stored again.
        try await overtaken(first) { await center.refreshAvailability() }
        XCTAssertEqual(center.availability, .availableOnOpenRouter, "the newer read is shown")
        XCTAssertFalse(center.sendConfirmed)
        XCTAssertTrue(StubProtocol.requests.isEmpty)

        // Overtaken by another item's confirmed request, which is sent with exactly its preview's body.
        try await overtaken(second) {
            StubProtocol.enqueue(status: 200, json: completion(Self.answer))
            await center.confirmSend(third)
        }
        XCTAssertEqual(StubProtocol.requests.map(\.body), [preview.body], "only the newer request is sent")
        guard case .explained = center.state(for: third) else { return XCTFail("\(center.state(for: third))") }
        XCTAssertEqual(center.sentText(for: third), String(decoding: preview.body, as: UTF8.self))
        XCTAssertTrue(center.sendConfirmed, "by the newer request alone")
    }

    /// A read for Settings that a key read as a request is sent overtook, and that then finds OpenRouter cannot be
    /// used, or does not answer in time, sets nothing back, so Settings does not show OpenRouter as unusable, or as not
    /// answering, while it stays chosen: it offers Check instead.
    func testASettingsReadOvertakenByAKeyReadAsARequestIsSentShowsNoUnusableStatus() async throws {
        for timesOut in [false, true] {
            StubProtocol.reset()
            let defaults = defaults()
            let keychain = FakeKeychain()
            let account = await account(defaults, keychain: keychain)
            let center = ExplainCenter(defaults: defaults, redactor: redactor, openRouter: account,
                                       availabilityTimeout: timesOut ? .seconds(1) : .seconds(15))
            XCTAssertTrue(center.choose(.openRouter))
            let item = ExplainKey("process:1")
            await center.explain(item) { _ in self.request() }
            let preview = try XCTUnwrap(confirming(center, item))

            keychain.holdsOtherCalls = true
            let read = Task { await center.refreshAvailability() }
            try await until { keychain.heldOtherCalls == 1 }
            XCTAssertEqual(center.availabilityStatus, .checking)
            StubProtocol.enqueue(status: 200, json: completion(Self.answer))
            await center.confirmSend(item)
            XCTAssertEqual(StubProtocol.requests.map(\.body), [preview.body])
            if timesOut {
                await read.value
                keychain.holdsOtherCalls = false
                keychain.releaseOtherCall()
            } else {
                keychain.failure = errSecInteractionNotAllowed
                keychain.holdsOtherCalls = false
                keychain.releaseOtherCall()
                await read.value
                keychain.failure = nil
            }
            XCTAssertNil(center.availabilityStatus, "Settings offers Check (timed out: \(timesOut))")
            XCTAssertEqual(center.choice, .openRouter)
            XCTAssertNil(center.notice)
            guard case .explained = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }

            // The next read, the latest check, is shown.
            await center.refreshAvailability()
            XCTAssertEqual(center.availabilityStatus, .read(.availableOnOpenRouter))
        }
    }

    /// A confirmed request refused as it is sent because the model ID holds the key replaced since, after a later check
    /// began, clears nothing and sets nothing back, so its item says only that nothing was sent, never that the model ID
    /// was cleared or to choose OpenRouter again.
    func testAnOvertakenRefusalAsARequestIsSentThatFindsTheModelIDHoldsTheKeyClaimsNoClear() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        let other = "tok-0123456789abcdef"
        account.model = "acme/\(other)"
        await account.modelChecked()
        XCTAssertTrue(center.choose(.openRouter))
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        let preview = try XCTUnwrap(confirming(center, item))

        try OpenRouterKeyStore(items: keychain).save(other)
        keychain.holdsDataReads = true
        let held = Task { await center.confirmSend(item) }
        try await until { keychain.heldDataReads == 1 }
        keychain.holdsDataReads = false
        await center.refreshAvailability()
        XCTAssertEqual(center.availability, .availableOnOpenRouter)
        keychain.releaseDataRead()
        await held.value
        XCTAssertEqual(center.choice, .openRouter)
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "openRouter", "stored as shown")
        XCTAssertNil(center.notice)
        XCTAssertEqual(account.checkedModel, "acme/\(other)", "not cleared by an overtaken refusal")
        XCTAssertEqual(account.model, "acme/\(other)")
        XCTAssertNil(account.modelError)
        let message = try XCTUnwrap(ExplainCenter.overtaken(.openRouterModelHeldKey))
        XCTAssertEqual(center.state(for: item), .failed(message, preview.request))
        XCTAssertFalse(message.contains("cleared"), message)
        XCTAssertFalse(message.contains("Choose OpenRouter again"), message)
        XCTAssertNil(center.sentText(for: item))
        XCTAssertFalse(center.sendConfirmed)
        XCTAssertTrue(StubProtocol.requests.isEmpty, "nothing sent with the key in the body")
    }

    /// The account's check of a model ID entry against the key, whose Keychain read failed, held until a later check
    /// began (SET-165), sets nothing back: the newer check, another item's Explain whose preview is shown or Settings'
    /// read that finds OpenRouter available, stands, and the preview's exact body is sent; Settings still says the model
    /// ID is not used. The latest such check, failing, still sets the choice back.
    func testAnOvertakenModelIDCheckSetsNothingBack() async throws {
        for byExplain in [true, false] {
            StubProtocol.reset()
            let defaults = defaults()
            let keychain = FakeKeychain()
            let account = await account(defaults, keychain: keychain)
            let center = center(defaults, account)
            XCTAssertTrue(center.choose(.openRouter))
            let item = ExplainKey("process:1")

            keychain.failure = errSecInteractionNotAllowed
            let preview = try await overtakingModelCheck(of: "openai/gpt-4o", byExplain: byExplain,
                                                         center, account, keychain, item, defaults)
            XCTAssertEqual(account.modelError, OpenRouterAccount.modelUncheckedMessage, "Settings still says so")
            XCTAssertEqual(account.checkedModel, "", "the entry is not used")
            try await assertOvertakerStands(preview, byExplain: byExplain, center, item)

            // The latest check of a model ID entry, failing, sets the choice back.
            keychain.failure = errSecInteractionNotAllowed
            account.model = "anthropic/claude-sonnet-4"
            await account.modelChecked()
            XCTAssertEqual(center.choice, .appleIntelligence)
            XCTAssertEqual(center.notice, ExplainCenter.notice(.modelUnchecked))
        }
    }

    /// The account's read of whether a key is stored, failing or finding none, held until a later check, another
    /// item's Explain whose preview is shown, began (SET-165), sets nothing back: the preview is kept and its exact body
    /// sent, while Settings shows what the read found. The latest such read still sets the choice back.
    func testAnOvertakenReadOfWhetherAKeyIsStoredSetsNothingBack() async throws {
        for findsNone in [false, true] {
            StubProtocol.reset()
            let defaults = defaults()
            let keychain = FakeKeychain()
            let account = await account(defaults, keychain: keychain)
            let center = center(defaults, account)
            XCTAssertTrue(center.choose(.openRouter))
            let item = ExplainKey("process:1")

            if findsNone {
                try OpenRouterKeyStore(items: keychain).remove()
            } else {
                keychain.failure = errSecInteractionNotAllowed
            }
            keychain.holdsSearches = true
            let read = Task { await account.refreshKey() }
            try await until { keychain.heldSearches == 1 }
            keychain.holdsSearches = false
            keychain.failure = nil
            if findsNone { try OpenRouterKeyStore(items: keychain).save(Self.key) }
            await center.explain(item) { _ in self.request() }
            let preview = try XCTUnwrap(confirming(center, item))
            keychain.releaseSearch()
            await read.value
            XCTAssertEqual(center.choice, .openRouter, "finds none: \(findsNone)")
            XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "openRouter", "stored as shown")
            XCTAssertNil(center.notice)
            XCTAssertEqual(account.presence, findsNone ? .absent : .unknown(shown: true), "Settings shows what it found")
            XCTAssertEqual(confirming(center, item), preview, "the newer preview is kept")
            StubProtocol.enqueue(status: 200, json: completion(Self.answer))
            await center.confirmSend(item)
            XCTAssertEqual(StubProtocol.requests.map(\.body), [preview.body])
            guard case .explained = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }

            // The latest read, failing or finding none, sets the choice back.
            if findsNone {
                try OpenRouterKeyStore(items: keychain).remove()
            } else {
                keychain.failure = errSecInteractionNotAllowed
            }
            await account.refreshKey()
            XCTAssertEqual(center.choice, .appleIntelligence)
            XCTAssertEqual(center.notice, ExplainCenter.notice(findsNone ? .noKey : .keyUnreadable))
        }
    }

    /// The account's check of a model ID entry that holds the key stored, which has no `sk-or-` in it, held until a
    /// later check began (SET-165): another item's Explain whose preview is shown, or Settings' read that finds
    /// OpenRouter available. The entry is still cleared, and Settings says why, but nothing is set back: the preview is
    /// kept and its exact body sent. The latest such check still sets the choice back.
    func testAnOvertakenModelIDCheckThatFindsTheKeyInTheEntryClearsItAndSetsNothingBack() async throws {
        let other = "tok-0123456789abcdef"
        for byExplain in [true, false] {
            StubProtocol.reset()
            let defaults = defaults()
            let keychain = FakeKeychain()
            let account = await account(defaults, keychain: keychain, key: other)
            let center = center(defaults, account)
            XCTAssertTrue(center.choose(.openRouter))
            let item = ExplainKey("process:1")

            let preview = try await overtakingModelCheck(of: "acme/\(other)", byExplain: byExplain,
                                                         center, account, keychain, item, defaults)
            XCTAssertEqual(account.model, "", "the entry is cleared")
            XCTAssertEqual(account.modelEntry, "")
            XCTAssertEqual(account.modelError, OpenRouterAccount.keyAsModelMessage)
            XCTAssertEqual(account.checkedModel, "", "openrouter/auto, as before")
            XCTAssertEqual(defaults.string(forKey: OpenRouterAccount.modelKey), "")
            try await assertOvertakerStands(preview, byExplain: byExplain, center, item)
            let sent = StubProtocol.requests.map { String(decoding: $0.body ?? Data(), as: UTF8.self) }
            XCTAssertFalse(sent.contains { $0.contains(other) }, "never sent the key")

            // The latest check finding the key in the entry sets the choice back.
            account.model = "acme/\(other)"
            await account.modelChecked()
            XCTAssertEqual(center.choice, .appleIntelligence)
            XCTAssertEqual(center.notice, ExplainCenter.notice(.modelHeldKey))
            XCTAssertEqual(account.model, "")
        }
    }

    /// The key test's read of the key, failing or finding none, held until a later check, another item's Explain whose
    /// preview is shown, began (SET-165), sets nothing back: the preview is kept and its exact body sent, while Settings
    /// shows what the read found and the test's failure. The latest such read still sets the choice back.
    func testAnOvertakenKeyTestReadSetsNothingBack() async throws {
        let unreadable = KeychainError(status: errSecInteractionNotAllowed).message
        let noKey = ExplainError.unavailable(.noOpenRouterKey).message
        for findsNone in [false, true] {
            StubProtocol.reset()
            let defaults = defaults()
            let keychain = FakeKeychain()
            let account = await account(defaults, keychain: keychain)
            let center = center(defaults, account)
            XCTAssertTrue(center.choose(.openRouter))
            let item = ExplainKey("process:1")

            /// Tests the key with its read failing or finding none, held until `overtake` has run.
            func testing(overtake: () async throws -> Void) async throws {
                if findsNone {
                    try OpenRouterKeyStore(items: keychain).remove()
                } else {
                    keychain.failure = errSecInteractionNotAllowed
                }
                keychain.holdsDataReads = true
                let test = Task { await account.testKey() }
                try await until { keychain.heldDataReads == 1 }
                keychain.holdsDataReads = false
                keychain.failure = nil
                if findsNone { try OpenRouterKeyStore(items: keychain).save(Self.key) }
                try await overtake()
                keychain.releaseDataRead()
                await test.value
                XCTAssertEqual(account.keyTest, .failed(findsNone ? noKey : unreadable))
                XCTAssertEqual(account.presence, findsNone ? .absent : .unknown(shown: true), "Settings shows it")
            }

            var preview: SendPreview?
            try await testing {
                await center.explain(item) { _ in self.request() }
                preview = try XCTUnwrap(confirming(center, item))
            }
            XCTAssertEqual(center.choice, .openRouter, "finds none: \(findsNone)")
            XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "openRouter", "stored as shown")
            XCTAssertNil(center.notice)
            let shown = try XCTUnwrap(preview)
            XCTAssertEqual(confirming(center, item), shown, "the newer preview is kept")
            XCTAssertTrue(StubProtocol.requests.isEmpty, "the key test sent nothing")
            StubProtocol.enqueue(status: 200, json: completion(Self.answer))
            await center.confirmSend(item)
            XCTAssertEqual(StubProtocol.requests.map(\.body), [shown.body])
            guard case .explained = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }

            // The latest key test read, failing or finding none, sets the choice back.
            try await testing {
                // Nothing overtakes the latest read.
            }
            XCTAssertEqual(center.choice, .appleIntelligence)
            XCTAssertEqual(center.notice, ExplainCenter.notice(findsNone ? .noKey : .keyUnreadable))
            XCTAssertEqual(StubProtocol.requests.count, 1)
        }
    }

    /// Remove Key that fails, then reads again whether a key is stored, failing or finding none, held until a later
    /// check, another item's Explain whose preview is shown, began (SET-165): it is reachable, since Explain sends
    /// again once the removal itself has failed. That read sets nothing back: the preview is kept and its exact body
    /// sent, while Settings shows what it found. The latest such read still sets the choice back.
    func testAnOvertakenReadAfterAFailedRemoveKeySetsNothingBack() async throws {
        for findsNone in [false, true] {
            StubProtocol.reset()
            let defaults = defaults()
            let keychain = FakeKeychain()
            let account = await account(defaults, keychain: keychain)
            let center = center(defaults, account)
            XCTAssertTrue(center.choose(.openRouter))
            let item = ExplainKey("process:1")

            /// Removes the key, which fails, with the read after it failing or finding none, held until `overtake` has
            /// run.
            func removing(overtake: () async throws -> Void) async throws {
                let calls = keychain.otherCalls
                keychain.failure = errSecInteractionNotAllowed
                keychain.holdsOtherCalls = true
                let removal = Task { await account.removeKey() }
                try await until { keychain.heldOtherCalls == 1 }
                // The removal fails; the read after it waits before it is made.
                keychain.releaseOtherCall()
                try await until { keychain.otherCalls == calls + 2 && keychain.heldOtherCalls == 1 }
                XCTAssertFalse(account.isChangingKey, "Explain can send again")
                keychain.holdsOtherCalls = false
                if findsNone {
                    keychain.failure = nil
                    try OpenRouterKeyStore(items: keychain).remove()
                }
                keychain.holdsSearches = true
                keychain.releaseOtherCall()
                try await until { keychain.heldSearches == 1 }
                keychain.holdsSearches = false
                keychain.failure = nil
                if findsNone { try OpenRouterKeyStore(items: keychain).save(Self.key) }
                try await overtake()
                let overtaken = keychain.otherCalls
                keychain.releaseSearch()
                await removal.value
                if center.choice == .openRouter {
                    // Settings' read once the removal has ended, which finds the key stored, is done before any next
                    // check.
                    try await until {
                        keychain.otherCalls > overtaken && center.availabilityStatus == .read(.availableOnOpenRouter)
                    }
                }
                XCTAssertEqual(account.keyError, KeychainError(status: errSecInteractionNotAllowed).message)
                XCTAssertEqual(account.presence, findsNone ? .absent : .unknown(shown: true), "Settings shows it")
            }

            var preview: SendPreview?
            try await removing {
                await center.explain(item) { _ in self.request() }
                preview = try XCTUnwrap(confirming(center, item))
            }
            XCTAssertEqual(center.choice, .openRouter, "finds none: \(findsNone)")
            XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "openRouter", "stored as shown")
            XCTAssertNil(center.notice)
            let shown = try XCTUnwrap(preview)
            XCTAssertEqual(confirming(center, item), shown, "the newer preview is kept")
            StubProtocol.enqueue(status: 200, json: completion(Self.answer))
            await center.confirmSend(item)
            XCTAssertEqual(StubProtocol.requests.map(\.body), [shown.body])
            guard case .explained = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }

            // The latest read after a failed removal, failing or finding none, sets the choice back.
            try await removing {
                // Nothing overtakes the latest read.
            }
            XCTAssertEqual(center.choice, .appleIntelligence)
            XCTAssertEqual(center.notice, ExplainCenter.notice(findsNone ? .noKey : .keyUnreadable))
            XCTAssertEqual(StubProtocol.requests.count, 1)
        }
    }

    /// A model ID entry that holds a key, and Remove Key, are changes the user made, not checks: they set the choice
    /// back at once, even while a later check, an Explain whose key read is held, is in flight (SET-165).
    func testChangesTheUserMakesSetTheChoiceBackWhileACheckIsInFlight() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        let item = ExplainKey("process:1")

        XCTAssertTrue(center.choose(.openRouter))
        keychain.holdsDataReads = true
        let entering = Task { await center.explain(item) { _ in self.request() } }
        try await until { keychain.heldDataReads == 1 }
        account.modelEntry = "x/\(Self.key)"
        XCTAssertEqual(center.choice, .appleIntelligence, "at once")
        XCTAssertEqual(center.notice, ExplainCenter.notice(.modelHeldKey))
        keychain.holdsDataReads = false
        keychain.releaseDataRead()
        await entering.value

        XCTAssertTrue(center.choose(.openRouter))
        keychain.holdsDataReads = true
        let removing = Task { await center.explain(item) { _ in self.request() } }
        try await until { keychain.heldDataReads == 1 }
        keychain.holdsDataReads = false
        await account.removeKey()
        XCTAssertEqual(center.choice, .appleIntelligence, "at once")
        XCTAssertEqual(center.notice, ExplainCenter.notice(.noKey))
        keychain.releaseDataRead()
        await removing.value
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "appleIntelligence", "stored as shown")
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    /// A model ID checked against the key stored then, which holds the key that replaced it outside System: the
    /// request is refused before it is previewed, so the key is never shown as the model or sent, and that sets the
    /// choice back, says why, and clears the model ID.
    func testAModelIDThatHoldsAKeyReplacedOutsideSystemSetsTheChoiceBackAndIsCleared() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        let other = "tok-0123456789abcdef"
        account.model = "acme/\(other)"
        await account.modelChecked()
        XCTAssertEqual(account.checkedModel, "acme/\(other)", "it does not hold the key stored now")
        XCTAssertTrue(center.choose(.openRouter))
        try OpenRouterKeyStore(items: keychain).save(other)

        let item = ExplainKey("process:1")
        let reads = keychain.dataReads
        await center.explain(item) { _ in self.request() }
        XCTAssertEqual(keychain.dataReads, reads + 1, "the key was read to check the model ID with")
        XCTAssertEqual(keychain.mainThreadDataReads, 0, "off the main thread")
        // Set back as availability was read, before a preview could be built.
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(center.state(for: item), .idle, "never previewed")
        XCTAssertTrue(StubProtocol.requests.isEmpty, "nothing sent with the key in the body")
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "appleIntelligence", "stored as shown")
        XCTAssertEqual(center.notice, ExplainCenter.notice(.modelHeldKey))
        XCTAssertEqual(account.checkedModel, "")
        XCTAssertEqual(account.model, "")
        XCTAssertEqual(account.modelError, OpenRouterAccount.keyAsModelMessage)
        XCTAssertEqual(defaults.string(forKey: "openRouterModel"), "")
        XCTAssertFalse(center.sendConfirmed)

        // Chosen again, it uses openrouter/auto.
        XCTAssertTrue(center.choose(.openRouter))
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        await center.explain(item) { _ in self.request() }
        let preview = try XCTUnwrap(confirming(center, item))
        XCTAssertTrue(preview.text.contains(#""model" : "openrouter/auto""#), preview.text)
        await center.confirmSend(item)
        XCTAssertEqual(StubProtocol.requests.map(\.body), [preview.body])

        // Set back however the refusal comes, the model ID in use having changed since included.
        let refusing = ExplainCenter(defaults: self.defaults(), redactor: redactor, openRouter: account,
                                     provider: { $0 == .openRouter ? RefusingProvider() : nil })
        XCTAssertTrue(refusing.choose(.openRouter))
        await refusing.explain(item) { _ in self.request() }
        await refusing.confirmSend(item)
        XCTAssertEqual(refusing.choice, .appleIntelligence)
        XCTAssertEqual(refusing.notice, ExplainCenter.notice(.modelHeldKey))
    }

    /// The key replaced outside System, after the preview was built, by one the model ID holds: OpenRouter refuses the
    /// confirmed body as it is sent, which sets the choice back, says why, and clears that model ID.
    func testAModelIDThatHoldsAKeyReplacedAfterThePreviewIsRefusedAsItIsSentAndCleared() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = center(defaults, account)
        let other = "tok-0123456789abcdef"
        account.model = "acme/\(other)"
        await account.modelChecked()
        XCTAssertEqual(account.checkedModel, "acme/\(other)")
        XCTAssertTrue(center.choose(.openRouter))
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        XCTAssertNotNil(confirming(center, item), "the model ID does not hold the key stored as it is built")

        try OpenRouterKeyStore(items: keychain).save(other)
        await center.confirmSend(item)
        XCTAssertTrue(StubProtocol.requests.isEmpty, "nothing sent with the key in the body")
        XCTAssertEqual(center.choice, .appleIntelligence)
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "appleIntelligence", "stored as shown")
        XCTAssertEqual(center.notice, ExplainCenter.notice(.modelHeldKey))
        XCTAssertEqual(account.checkedModel, "")
        XCTAssertEqual(account.model, "")
        XCTAssertEqual(account.modelError, OpenRouterAccount.keyAsModelMessage)
        XCTAssertEqual(defaults.string(forKey: "openRouterModel"), "")
        XCTAssertFalse(center.sendConfirmed)
        XCTAssertTrue(center.choose(.openRouter))
        XCTAssertEqual(center.state(for: item), .idle)
        XCTAssertNil(center.sentText(for: item))
    }

    /// A preview is sent only with the key checked as it was built: the key replaced outside System since (so Add Key
    /// never withdrew the preview) sends nothing, keeps the choice, and the item can be asked again, when its new
    /// preview is sent with the new key. A Send from the earlier sheet sends nothing then.
    func testAPreviewIsSentOnlyWithTheKeyCheckedAsItWasBuilt() async throws {
        let (center, keychain, _) = await chosen()
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        let preview = try XCTUnwrap(confirming(center, item))

        let other = "sk-or-v1-" + String(repeating: "fedcba9876543210", count: 4)
        try OpenRouterKeyStore(items: keychain).save(other)
        await center.confirmSend(item, preview: preview)
        XCTAssertTrue(StubProtocol.requests.isEmpty, "not sent with a key the preview was not checked with")
        XCTAssertEqual(center.state(for: item), .failed(OpenRouterProvider.keyChanged, preview.request))
        XCTAssertNil(center.sentText(for: item), "nothing left this Mac")
        XCTAssertFalse(center.sendConfirmed)
        XCTAssertEqual(center.choice, .openRouter, "a key is stored, so the choice is kept")
        XCTAssertNil(center.notice)

        await center.explain(item) { _ in self.request() }
        let checked = try XCTUnwrap(confirming(center, item))
        XCTAssertEqual(checked.body, preview.body)
        XCTAssertNotEqual(checked, preview, "checked with another key")
        await center.confirmSend(item, preview: preview)
        XCTAssertTrue(StubProtocol.requests.isEmpty, "the earlier sheet's Send is not this preview's")
        XCTAssertEqual(center.state(for: item), .confirming(checked))

        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        await center.confirmSend(item, preview: checked)
        XCTAssertEqual(StubProtocol.requests.map(\.body), [checked.body])
        XCTAssertEqual(StubProtocol.requests.first?.headers["Authorization"], "Bearer \(other)")
        guard case .explained = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }
        XCTAssertEqual(center.sentText(for: item), checked.text)
    }

    func testARequestRefusedBeforeItIsSentKeepsNeitherItsStateNorItsBody() async throws {
        let defaults = defaults()
        let account = await account(defaults, keychain: FakeKeychain())
        let item = ExplainKey("process:1")
        for refusal in [AIAvailability.openRouterModelHeldKey, .noOpenRouterKey, .openRouterKeyUnreadable] {
            let center = ExplainCenter(defaults: self.defaults(), redactor: redactor, openRouter: account,
                                       provider: { $0 == .openRouter ? RefusingProvider(refusal: refusal) : nil })
            XCTAssertTrue(center.choose(.openRouter))
            await center.explain(item) { _ in self.request() }
            await center.confirmSend(item)
            XCTAssertEqual(center.choice, .appleIntelligence, "\(refusal)")
            // The key is still stored, so the reason the request was refused is not shown once chosen again.
            await account.refreshKey()
            XCTAssertTrue(center.choose(.openRouter), "\(refusal)")
            XCTAssertEqual(center.state(for: item), .idle, "\(refusal)")
            XCTAssertNil(center.sentText(for: item), "\(refusal): nothing left this Mac")
        }

        // A refusal that does not set the choice back is shown, with nothing sent.
        let center = ExplainCenter(defaults: self.defaults(), redactor: redactor, openRouter: account,
                                   provider: { $0 == .openRouter ? RefusingProvider(refusal: .notInThisBuild) : nil })
        XCTAssertTrue(center.choose(.openRouter))
        await center.explain(item) { _ in self.request() }
        await center.confirmSend(item)
        XCTAssertEqual(center.choice, .openRouter)
        XCTAssertEqual(center.state(for: item), .unavailable(.notInThisBuild))
        XCTAssertNil(center.sentText(for: item), "nothing left this Mac")
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    // MARK: Send preview

    func testTheFirstRequestWaitsForThePreviewAndTheBodySentIsTheBodyShownByteForByte() async throws {
        let (center, _, _) = await chosen()
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        let first = ExplainKey("process:1")
        await center.explain(first) { _ in self.request("syncd") }
        let preview = try XCTUnwrap(confirming(center, first))
        XCTAssertTrue(StubProtocol.requests.isEmpty, "nothing is sent before the user confirms")
        XCTAssertEqual(preview.provider, .openRouter)
        XCTAssertEqual(preview.request, request("syncd"))
        XCTAssertTrue(preview.text.contains(request("syncd").promptText.jsonEscaped), "the redacted request, as JSON")
        XCTAssertFalse(preview.text.contains(Self.key))

        await center.confirmSend(first)
        XCTAssertEqual(StubProtocol.requests.count, 1)
        XCTAssertEqual(StubProtocol.requests.first?.body, preview.body, "sent byte for byte as shown")
        XCTAssertEqual(StubProtocol.requests.first?.headers["Authorization"], "Bearer \(Self.key)", "with the key checked")
        guard case .explained = center.state(for: first) else { return XCTFail("\(center.state(for: first))") }
        XCTAssertTrue(center.sendConfirmed)
        XCTAssertEqual(center.sentText(for: first), preview.text, "What was sent shows the body")

        // Not shown again this session.
        let second = ExplainKey("process:2")
        await center.explain(second) { _ in self.request("cloudd") }
        guard case .explained = center.state(for: second) else { return XCTFail("\(center.state(for: second))") }
        XCTAssertEqual(StubProtocol.requests.count, 2)
    }

    func testCancellingThePreviewSendsNothingAndItIsShownAgain() async throws {
        let (center, _, _) = await chosen()
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        XCTAssertNotNil(confirming(center, item))
        center.cancelSend(item)
        XCTAssertEqual(center.state(for: item), .idle)
        await center.confirmSend(item)
        XCTAssertTrue(StubProtocol.requests.isEmpty, "a cancelled preview cannot be sent")
        XCTAssertFalse(center.sendConfirmed)

        await center.explain(item) { _ in self.request() }
        XCTAssertNotNil(confirming(center, item), "still required")
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    /// Whether it reached OpenRouter is not known, so the next request is previewed too.
    func testAConfirmedRequestThatOpenRouterDidNotAnswerLeavesThePreviewRequired() async throws {
        let (center, _, _) = await chosen()
        StubProtocol.enqueue(error: URLError(.notConnectedToInternet))
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        await center.confirmSend(item)
        guard case .failed = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }
        XCTAssertFalse(center.sendConfirmed)
        XCTAssertNil(center.sentText(for: item), "not known to have reached OpenRouter")
        await center.explain(ExplainKey("process:2")) { _ in self.request("cloudd") }
        XCTAssertNotNil(confirming(center, ExplainKey("process:2")))
        XCTAssertEqual(StubProtocol.requests.count, 1)
    }

    /// A confirmed request that does not answer in time while its key is read never left this Mac: no body is kept.
    func testAConfirmedRequestThatTimesOutBeforeItIsSentKeepsNoBody() async throws {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain)
        let center = ExplainCenter(defaults: defaults, redactor: redactor, openRouter: account,
                                   answerTimeout: .milliseconds(200))
        XCTAssertTrue(center.choose(.openRouter))
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        XCTAssertNotNil(confirming(center, item))
        keychain.holdsDataReads = true
        await center.confirmSend(item)
        XCTAssertEqual(keychain.heldDataReads, 1, "timed out while the key was read")
        guard case let .failed(message, _) = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }
        XCTAssertTrue(message.contains("did not answer"), message)
        XCTAssertNil(center.sentText(for: item), "nothing left this Mac")
        XCTAssertFalse(center.sendConfirmed)
        keychain.holdsDataReads = false
        keychain.releaseDataRead()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    /// OpenRouter answering a confirmed request with an error status, after the retry, with an error, or with a refusal
    /// shows it reached OpenRouter: no preview is shown again this session.
    func testAConfirmedRequestThatOpenRouterAnsweredWithAFailureIsNotPreviewedAgain() async throws {
        let answers: [[(Int, String)]] = [
            [(401, #"{"error":{"code":401,"message":"No auth credentials found"}}"#)],
            [(402, #"{"error":{"code":402,"message":"Insufficient credits"}}"#)],
            [(503, #"{"error":{"code":503,"message":"Busy"}}"#), (503, #"{"error":{"code":503,"message":"Busy"}}"#)],
            [(200, #"{"error":{"code":502,"message":"Upstream failed"}}"#)],
            [(200, #"{"choices":[{"message":{"content":"","refusal":"No."}}]}"#)]
        ]
        for answer in answers {
            StubProtocol.reset()
            let (center, _, _) = await chosen()
            for (status, json) in answer { StubProtocol.enqueue(status: status, json: json) }
            let item = ExplainKey("process:1")
            await center.explain(item) { _ in self.request() }
            let preview = try XCTUnwrap(confirming(center, item))
            await center.confirmSend(item)
            guard case .failed = center.state(for: item) else { return XCTFail("\(answer): \(center.state(for: item))") }
            XCTAssertTrue(center.sendConfirmed, "\(answer)")
            XCTAssertEqual(center.sentText(for: item), preview.text, "\(answer): it reached OpenRouter")

            StubProtocol.enqueue(status: 200, json: completion(Self.answer))
            let next = ExplainKey("process:2")
            await center.explain(next) { _ in self.request("cloudd") }
            guard case .explained = center.state(for: next) else { return XCTFail("\(answer): \(center.state(for: next))") }
            XCTAssertEqual(StubProtocol.requests.count, answer.count + 1, "\(answer)")
        }
    }

    /// Every request sent before OpenRouter answered a confirmed one was itself previewed and confirmed: one asked for
    /// while the first confirmed request is on its way waits for its own preview.
    func testEveryRequestBeforeTheFirstAnswerIsPreviewedItself() async throws {
        let (center, keychain, _) = await chosen()
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        let a = ExplainKey("process:a"), b = ExplainKey("process:b"), c = ExplainKey("process:c")
        await center.explain(a) { _ in self.request("alpha") }
        await center.explain(b) { _ in self.request("beta") }
        let previewA = try XCTUnwrap(confirming(center, a))
        let previewB = try XCTUnwrap(confirming(center, b))
        XCTAssertNotEqual(previewA.body, previewB.body)

        keychain.holdsDataReads = true
        let sendingA = Task { await center.confirmSend(a) }
        try await until { keychain.heldDataReads == 1 }
        // C's own read of the key, which checks the model ID before its preview, is not held.
        keychain.holdsDataReads = false
        await center.explain(c) { _ in self.request("gamma") }
        XCTAssertNotNil(confirming(center, c), "A has not been answered yet")
        keychain.releaseDataRead()
        await sendingA.value
        XCTAssertEqual(StubProtocol.requests.map(\.body), [previewA.body])
        XCTAssertTrue(center.sendConfirmed)
        XCTAssertNotNil(confirming(center, b), "a preview already shown waits for the user")

        await center.confirmSend(b)
        XCTAssertEqual(StubProtocol.requests.map(\.body), [previewA.body, previewB.body])
        let d = ExplainKey("process:d")
        await center.explain(d) { _ in self.request("delta") }
        guard case .explained = center.state(for: d) else { return XCTFail("\(center.state(for: d))") }
    }

    func testChangingTheProviderEndsAPreviewAndAConfirmedRequestBeforeItIsSent() async throws {
        let (center, keychain, _) = await chosen()
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        XCTAssertNotNil(confirming(center, item))
        center.choose(.appleIntelligence)
        XCTAssertTrue(center.choose(.openRouter))
        XCTAssertEqual(center.state(for: item), .idle, "the preview is withdrawn")
        await center.confirmSend(item)
        XCTAssertTrue(StubProtocol.requests.isEmpty)

        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        await center.explain(item) { _ in self.request() }
        keychain.holdsDataReads = true
        let sending = Task { await center.confirmSend(item) }
        try await until { keychain.heldDataReads == 1 }
        center.choose(.none)
        keychain.holdsDataReads = false
        keychain.releaseDataRead()
        await sending.value
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(StubProtocol.requests.isEmpty, "cancelled before it went out")
        XCTAssertFalse(center.sendConfirmed)
        XCTAssertTrue(center.choose(.openRouter))
        XCTAssertEqual(center.state(for: item), .idle)
    }

    func testRemovingTheKeyWhileARequestReadsItSendsNothing() async throws {
        let (center, keychain, account) = await chosen()
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        keychain.holdsDataReads = true
        let sending = Task { await center.confirmSend(item) }
        try await until { keychain.heldDataReads == 1 }
        // The removal is held, so only Remove Key starting can end the request.
        keychain.holdsOtherCalls = true
        let removing = Task { await account.removeKey() }
        try await until { keychain.heldOtherCalls == 1 }
        XCTAssertEqual(center.state(for: item), .idle, "ended as Remove Key starts, before the Keychain is changed")
        keychain.holdsDataReads = false
        keychain.releaseDataRead()
        await sending.value
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(StubProtocol.requests.isEmpty, "nothing sent with the key being removed")
        keychain.holdsOtherCalls = false
        keychain.releaseOtherCall()
        await removing.value
        XCTAssertEqual(center.choice, .appleIntelligence)
    }

    /// No request to OpenRouter is begun, confirmed, or sent while Remove Key or Add Key waits for the Keychain, so none
    /// reads, or is sent with, the key being removed or replaced, even once the session's preview was confirmed.
    func testNothingIsSentWhileTheKeyIsBeingRemovedOrReplaced() async throws {
        for replacing in [false, true] {
            StubProtocol.reset()
            let (center, keychain, account) = await chosen()
            StubProtocol.enqueue(status: 200, json: completion(Self.answer))
            let first = ExplainKey("process:1")
            await center.explain(first) { _ in self.request() }
            await center.confirmSend(first)
            XCTAssertTrue(center.sendConfirmed)
            // Answers a request sent during the change, were one sent, then the one sent after it.
            StubProtocol.enqueue(status: 200, json: completion(Self.answer))
            StubProtocol.enqueue(status: 200, json: completion(Self.answer))

            // The key test holds the Keychain queue, so the change waits behind it; whether a key is stored, and the
            // key, still answer to the provider, which reads them on its own.
            keychain.holdsDataReads = true
            let testing = Task { await account.testKey() }
            try await until { keychain.heldDataReads == 1 }
            keychain.holdsDataReads = false
            let changing = Task {
                if replacing { await account.addKey("sk-or-v1-" + String(repeating: "f", count: 64)) } else { await account.removeKey() }
            }
            try await until { account.isChangingKey }
            let waiting = ExplainKey("process:2")
            await center.explain(waiting) { _ in self.request("cloudd") }
            XCTAssertEqual(center.state(for: waiting), .failed(ExplainCenter.keyChanging, request("cloudd")), "\(replacing)")
            await center.confirmSend(waiting)
            XCTAssertEqual(StubProtocol.requests.count, 1, "nothing sent while the key changes (\(replacing))")

            keychain.releaseDataRead()
            await changing.value
            await testing.value
            XCTAssertEqual(StubProtocol.requests.count, 1, "\(replacing)")
            XCTAssertFalse(StubProtocol.requests.dropFirst().contains { $0.headers["Authorization"] == "Bearer \(Self.key)" })
            XCTAssertEqual(center.choice, replacing ? .openRouter : .appleIntelligence)
            guard replacing else { continue }
            // Once replaced, a request is sent, with the new key.
            await center.explain(waiting) { _ in self.request("cloudd") }
            guard case .explained = center.state(for: waiting) else { return XCTFail("\(center.state(for: waiting))") }
            XCTAssertEqual(StubProtocol.requests.last?.headers["Authorization"], "Bearer sk-or-v1-" + String(repeating: "f", count: 64))
        }
    }

    /// A preview made before Remove Key starts is withdrawn then, and cannot be sent while the key is removed.
    func testAPreviewShownBeforeRemoveKeyCannotBeSentWhileItWaits() async throws {
        let (center, keychain, account) = await chosen()
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        XCTAssertNotNil(confirming(center, item))
        keychain.holdsOtherCalls = true
        let removing = Task { await account.removeKey() }
        try await until { keychain.heldOtherCalls == 1 }
        XCTAssertEqual(center.state(for: item), .idle, "withdrawn as Remove Key starts")
        await center.confirmSend(item)
        await center.explain(item) { _ in self.request() }
        XCTAssertEqual(center.state(for: item), .failed(ExplainCenter.keyChanging, request()))
        keychain.holdsOtherCalls = false
        keychain.releaseOtherCall()
        await removing.value
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    /// Add Key ends the status Settings shows for OpenRouter as it starts; once the key is replaced and OpenRouter is
    /// still chosen, it is read again, so Settings does not fall back to a bare Check. Nothing is sent.
    func testReplacingTheKeyReadsOpenRouterAvailabilityAgain() async throws {
        let (center, keychain, account) = await chosen()
        await center.refreshAvailability()
        XCTAssertEqual(center.availabilityStatus, .read(.availableOnOpenRouter))
        keychain.holdsOtherCalls = true
        let replacing = Task { await account.addKey("sk-or-v1-" + String(repeating: "f", count: 64)) }
        try await until { keychain.heldOtherCalls == 1 }
        XCTAssertNil(center.availabilityStatus, "ended as the change starts")
        keychain.holdsOtherCalls = false
        keychain.releaseOtherCall()
        let stored = await replacing.value
        XCTAssertTrue(stored)
        try await until { center.availabilityStatus == .read(.availableOnOpenRouter) }
        XCTAssertEqual(center.choice, .openRouter)
        XCTAssertTrue(StubProtocol.requests.isEmpty)
    }

    func testTurningFolderNamesOffWithdrawsAPreviewAndStopsASendBuiltWithThem() async throws {
        let (center, keychain, _) = await chosen()
        center.sendFolderNames = true
        let item = ExplainKey("disk:/Users/jdoe/dev/secret-client")
        let build = { (redactor: ExplainRedactor) -> ExplainRequest? in
            var facts = ExplainFacts(kind: .folder, name: redactor.name(ofPath: "/Users/jdoe/dev/secret-client"))
            facts.path = "/Users/jdoe/dev/secret-client"
            return ExplainRequest(facts, redactor: redactor)
        }
        await center.explain(item, request: build)
        XCTAssertTrue(try XCTUnwrap(confirming(center, item)).text.contains("secret-client"))
        center.sendFolderNames = false
        XCTAssertEqual(center.state(for: item), .failed(ExplainCenter.changedBeforeSending, build(redactor.sendingFolderNames(true))!))
        await center.confirmSend(item)
        XCTAssertTrue(StubProtocol.requests.isEmpty)

        // Confirmed, then turned off while the key is read: nothing is sent.
        center.sendFolderNames = true
        await center.explain(item, request: build)
        keychain.holdsDataReads = true
        let sending = Task { await center.confirmSend(item) }
        try await until { keychain.heldDataReads == 1 }
        center.sendFolderNames = false
        keychain.holdsDataReads = false
        keychain.releaseDataRead()
        await sending.value
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(StubProtocol.requests.isEmpty)
        guard case let .failed(message, _) = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }
        XCTAssertEqual(message, ExplainCenter.changedWhileSending)
        XCTAssertNil(center.sentText(for: item), "nothing left this Mac")
    }

    /// Send sends only the preview its sheet showed while it is still the item's: once that one was withdrawn and
    /// another built, the earlier Send sends nothing and the new preview still waits.
    func testASendFromAWithdrawnPreviewSendsNothing() async throws {
        let (center, _, _) = await chosen()
        center.sendFolderNames = true
        let item = ExplainKey("disk:/Users/jdoe/dev/secret-client")
        let build = { (redactor: ExplainRedactor) -> ExplainRequest? in
            var facts = ExplainFacts(kind: .folder, name: redactor.name(ofPath: "/Users/jdoe/dev/secret-client"))
            facts.path = "/Users/jdoe/dev/secret-client"
            return ExplainRequest(facts, redactor: redactor)
        }
        await center.explain(item, request: build)
        let shown = try XCTUnwrap(confirming(center, item))
        center.sendFolderNames = false
        await center.explain(item, request: build)
        let current = try XCTUnwrap(confirming(center, item))
        XCTAssertFalse(current.text.contains("secret-client"))

        await center.confirmSend(item, preview: shown)
        XCTAssertTrue(StubProtocol.requests.isEmpty, "the withdrawn preview is not sent, nor the one not confirmed")
        XCTAssertEqual(center.state(for: item), .confirming(current))

        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        await center.confirmSend(item, preview: current)
        XCTAssertEqual(StubProtocol.requests.map(\.body), [current.body])
    }

    /// A withdrawn preview's Send authorizes nothing, even when the one built since has the same body and key.
    func testASendFromAWithdrawnPreviewSendsNothingWhenTheOneBuiltSinceIsTheSame() async throws {
        let (center, _, _) = await chosen()
        let item = ExplainKey("process:1")
        let withdrawals: [(String, () -> Void)] = [
            ("cancelled", { center.cancelSend(item) }),
            ("provider changed", {
                center.choose(.appleIntelligence)
                XCTAssertTrue(center.choose(.openRouter))
            })
        ]
        for (withdrawal, withdraw) in withdrawals {
            await center.explain(item) { _ in self.request() }
            let shown = try XCTUnwrap(confirming(center, item), withdrawal)
            withdraw()
            await center.explain(item) { _ in self.request() }
            let current = try XCTUnwrap(confirming(center, item), withdrawal)
            XCTAssertEqual(current.body, shown.body, withdrawal)
            XCTAssertEqual(current.checkedKey, shown.checkedKey, withdrawal)

            await center.confirmSend(item, preview: shown)
            XCTAssertTrue(StubProtocol.requests.isEmpty, "\(withdrawal): the withdrawn preview's Send sends nothing")
            XCTAssertEqual(center.state(for: item), .confirming(current), withdrawal)
            XCTAssertFalse(center.sendConfirmed, withdrawal)
            center.cancelSend(item)
        }

        await center.explain(item) { _ in self.request() }
        let current = try XCTUnwrap(confirming(center, item))
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        await center.confirmSend(item, preview: current)
        XCTAssertEqual(StubProtocol.requests.map(\.body), [current.body])
        XCTAssertEqual(StubProtocol.requests.first?.headers["Authorization"], "Bearer \(Self.key)")
        guard case .explained = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }
    }

    func testTurningFolderNamesOffDuringTheBackoffSendsNoRetry() async throws {
        let backoff = WaitRecorder()
        let (center, _, _) = await chosen(sleep: { duration in
            await backoff.record(duration)
            // Long enough that a retry sent after it would be seen; a cancelled task ends it at once.
            try await Task.sleep(for: .seconds(2))
        })
        center.sendFolderNames = true
        StubProtocol.enqueue(status: 503, json: #"{"error":{"code":503,"message":"Busy"}}"#)
        StubProtocol.enqueue(status: 200, json: completion(Self.answer))
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        let sending = Task { await center.confirmSend(item) }
        try await until { !backoff.durations.isEmpty }
        center.sendFolderNames = false
        await sending.value
        try await Task.sleep(for: .milliseconds(2_100))
        XCTAssertEqual(StubProtocol.requests.count, 1, "no retry of a body built with folder names")
        guard case let .failed(message, _) = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }
        XCTAssertEqual(message, ExplainCenter.changedWhileSending)
    }

    func testTheOnDeviceProviderIsNeverPreviewed() async throws {
        let provider = FakeProvider()
        let center = ExplainCenter(defaults: defaults(), redactor: redactor, provider: { $0 == .appleIntelligence ? provider : nil })
        center.choose(.appleIntelligence)
        let item = ExplainKey("process:1")
        await center.explain(item) { _ in self.request() }
        guard case .explained = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }
        XCTAssertNil(center.sentText(for: item), "nothing left this Mac")
        XCTAssertFalse(center.sendConfirmed)
    }

    // MARK: Helpers

    private func defaults() -> UserDefaults {
        let name = "OpenRouterExplainTests-\(UUID().uuidString)"
        addTeardownBlock { UserDefaults().removePersistentDomain(forName: name) }
        return UserDefaults(suiteName: name)!
    }

    private func completion(_ content: String) -> String {
        let message = try! JSONSerialization.data(withJSONObject: ["choices": [["message": ["role": "assistant", "content": content]]]])
        return String(decoding: message, as: UTF8.self)
    }

    /// An account as the app makes it at launch, before it reads whether a key is stored.
    private func launching(_ defaults: UserDefaults, keychain: FakeKeychain,
                           sleep: @escaping @Sendable (Duration) async throws -> Void = { _ in }) -> OpenRouterAccount {
        let client = OpenRouterClient(session: StubProtocol.session(), log: RecordingLog(), sleep: sleep)
        return OpenRouterAccount(keys: OpenRouterKeyStore(items: keychain), client: client, defaults: defaults,
                                 log: RecordingLog())
    }

    /// An account that has read whether a key is stored; `key`, when given, is stored first.
    private func account(_ defaults: UserDefaults, keychain: FakeKeychain, key: String? = OpenRouterExplainTests.key,
                         sleep: @escaping @Sendable (Duration) async throws -> Void = { _ in }) async -> OpenRouterAccount {
        if let key { try? OpenRouterKeyStore(items: keychain).save(key) }
        let account = launching(defaults, keychain: keychain, sleep: sleep)
        await account.refreshKey()
        return account
    }

    /// Explain with the live providers and `account`.
    private func center(_ defaults: UserDefaults, _ account: OpenRouterAccount) -> ExplainCenter {
        ExplainCenter(defaults: defaults, redactor: redactor, openRouter: account)
    }

    /// Explain with OpenRouter chosen and a key stored.
    private func chosen(sleep: @escaping @Sendable (Duration) async throws -> Void = { _ in }) async
        -> (ExplainCenter, FakeKeychain, OpenRouterAccount) {
        let defaults = defaults()
        let keychain = FakeKeychain()
        let account = await account(defaults, keychain: keychain, sleep: sleep)
        let center = center(defaults, account)
        XCTAssertTrue(center.choose(.openRouter))
        return (center, keychain, account)
    }

    private func request(_ name: String = "syncd") -> ExplainRequest {
        ExplainRequest(ExplainFacts(kind: .process, name: name), redactor: redactor)
    }

    private func confirming(_ center: ExplainCenter, _ item: ExplainKey) -> SendPreview? {
        if case let .confirming(preview) = center.state(for: item) { preview } else { nil }
    }

    /// Holds the account's check of the model ID `model` at its Keychain read until another item's Explain shows its
    /// preview, or Settings' read finds OpenRouter available, then releases it, and asserts that the overtaken check set
    /// nothing back. Returns the preview shown, if any.
    private func overtakingModelCheck(of model: String, byExplain: Bool, _ center: ExplainCenter,
                                      _ account: OpenRouterAccount, _ keychain: FakeKeychain, _ item: ExplainKey,
                                      _ defaults: UserDefaults) async throws -> SendPreview? {
        keychain.holdsDataReads = true
        account.model = model
        try await until { keychain.heldDataReads == 1 }
        keychain.holdsDataReads = false
        keychain.failure = nil
        if byExplain {
            await center.explain(item) { _ in self.request() }
            XCTAssertNotNil(confirming(center, item))
        } else {
            await center.refreshAvailability()
            XCTAssertEqual(center.availability, .availableOnOpenRouter)
        }
        let preview = confirming(center, item)
        keychain.releaseDataRead()
        await account.modelChecked()
        XCTAssertEqual(center.choice, .openRouter, "by Explain: \(byExplain)")
        XCTAssertEqual(defaults.string(forKey: ExplainCenter.choiceKey), "openRouter", "stored as shown")
        XCTAssertNil(center.notice)
        return preview
    }

    /// Asserts that the check which overtook one stands: its preview is kept and confirming it sends exactly its body,
    /// or Settings shows its read and nothing is sent.
    private func assertOvertakerStands(_ preview: SendPreview?, byExplain: Bool, _ center: ExplainCenter,
                                       _ item: ExplainKey) async throws {
        if byExplain {
            let shown = try XCTUnwrap(preview)
            XCTAssertEqual(confirming(center, item), shown, "the newer preview is kept")
            StubProtocol.enqueue(status: 200, json: completion(Self.answer))
            await center.confirmSend(item)
            XCTAssertEqual(StubProtocol.requests.map(\.body), [shown.body])
            guard case .explained = center.state(for: item) else { return XCTFail("\(center.state(for: item))") }
        } else {
            XCTAssertEqual(center.availabilityStatus, .read(.availableOnOpenRouter), "the newer read is shown")
            XCTAssertTrue(StubProtocol.requests.isEmpty)
        }
    }

    /// The reads of whether a key is stored made since `calls` other than one made here: the main actor starts the
    /// task a set-back reads it again in before resuming its caller, and the Keychain queue makes its calls in order,
    /// so one asked for is counted by the time this read returns.
    private func rereads(since calls: Int, _ keychain: FakeKeychain, _ account: OpenRouterAccount) async -> Int {
        await account.refreshKey()
        return keychain.otherCalls - calls - 1
    }

    /// Waits until `condition` holds.
    private func until(_ condition: () -> Bool) async throws {
        for _ in 0..<2_000 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("never")
        throw CancellationError()
    }
}

private extension ExplainCenter {
    /// Send, from the sheet showing the item's preview as it is now; nothing when none is shown.
    func confirmSend(_ item: ExplainKey) async {
        guard case let .confirming(preview) = state(for: item) else { return }
        await confirmSend(item, preview: preview)
    }
}

/// Available, then refuses every request before sending it, by default because the model ID holds the key, as
/// `OpenRouterProvider` does.
private struct RefusingProvider: AIProvider {
    var refusal = AIAvailability.openRouterModelHeldKey

    func availability() async -> AIAvailability { .availableOnOpenRouter }
    func explain(_: ExplainRequest) async throws -> ExplanationDraft { throw ExplainError.unavailable(refusal) }
    func sentBody(for _: ExplainRequest) throws -> Data? { Data("{}".utf8) }
}

private extension String {
    /// As a JSON string's contents, with `/` unescaped as the body writes it.
    var jsonEscaped: String {
        let data = try! JSONSerialization.data(withJSONObject: self, options: [.fragmentsAllowed, .withoutEscapingSlashes])
        return String(String(decoding: data, as: UTF8.self).dropFirst().dropLast())
    }
}
