import Darwin
import Foundation
import Security
@testable import SystemCore
import XCTest

final class CodeSignatureTests: XCTestCase {
    private var folder: URL!

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("CodeSignatureTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: folder)
    }

    func testTheCacheHitsOnAnUnchangedFileAndMissesAfterItChanges() throws {
        let executable = folder.appendingPathComponent("tool")
        try Data("v1".utf8).write(to: executable)
        let fixtures = FixtureSignalReaders()
        fixtures.signatures = [10: signed("dev.example.tool"), 11: signed("dev.example.tool")]
        let reader = cached(fixtures)

        XCTAssertEqual(reader.codeSignature(of: started(10), executablePath: executable.path), signed("dev.example.tool"))
        XCTAssertEqual(reader.codeSignature(of: started(11), executablePath: executable.path), signed("dev.example.tool"))
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 10), 1)
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 11), 0, "a second process running the same file is a hit")

        // A rebuilt file of the same size, run by a process started afterwards.
        fixtures.signatures[12] = signed("dev.example.tool.v2")
        try Data("v2".utf8).write(to: executable)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: 60)], ofItemAtPath: executable.path)
        XCTAssertEqual(reader.codeSignature(of: started(12), executablePath: executable.path), signed("dev.example.tool.v2"))
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 12), 1)

        // A change in size with the modification time put back is a miss too.
        let modified = try XCTUnwrap(FileManager.default.attributesOfItem(atPath: executable.path)[.modificationDate] as? Date)
        try Data("version 3".utf8).write(to: executable)
        try FileManager.default.setAttributes([.modificationDate: modified], ofItemAtPath: executable.path)
        _ = reader.codeSignature(of: started(12), executablePath: executable.path)
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 12), 2)
    }

    func testAFileReplacedWithItsOldModificationTimeAndSizeIsAMiss() throws {
        let executable = folder.appendingPathComponent("tool")
        try Data("v1".utf8).write(to: executable)
        let modified = Date(timeIntervalSince1970: 1_700_000_000)
        try FileManager.default.setAttributes([.modificationDate: modified], ofItemAtPath: executable.path)
        let fixtures = FixtureSignalReaders()
        fixtures.signatures = [10: signed("dev.example.tool"), 11: signed("dev.example.tool.v2")]
        let reader = cached(fixtures)
        _ = reader.codeSignature(of: started(10), executablePath: executable.path)

        // An installer that copies the new version over with the archive's modification time.
        let replacement = folder.appendingPathComponent("tool.new")
        try Data("v2".utf8).write(to: replacement)
        try FileManager.default.setAttributes([.modificationDate: modified], ofItemAtPath: replacement.path)
        Thread.sleep(forTimeInterval: 0.01)
        XCTAssertEqual(rename(replacement.path, executable.path), 0)

        XCTAssertEqual(reader.codeSignature(of: started(11), executablePath: executable.path), signed("dev.example.tool.v2"))
    }

    func testOnlyAReadWhoseProcessIsStillTheSameIdentityFillsTheCache() throws {
        let executable = folder.appendingPathComponent("tool")
        try Data("v1".utf8).write(to: executable)
        let fixtures = FixtureSignalReaders()
        // pid 10 changed hands during its read: the signature may be another program's.
        fixtures.signatures = [10: signed("dev.example.other"), 11: signed("dev.example.tool")]
        fixtures.reusedPIDs = [10]
        let reader = cached(fixtures)

        _ = reader.codeSignature(of: started(10), executablePath: executable.path)
        XCTAssertEqual(reader.codeSignature(of: started(11), executablePath: executable.path), signed("dev.example.tool"))
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 11), 1, "the rejected read left no entry")
    }

    func testAReadOfAProcessThatRanExecMeanwhileFillsNoEntryAndAnEntryIsNotUsedForOne() throws {
        let executable = folder.appendingPathComponent("tool")
        try Data("v1".utf8).write(to: executable)
        let fixtures = FixtureSignalReaders()
        // pid 10 was sampled running the tool but ran `exec /bin/sleep` before its signature was read, so keeping
        // its PID and start time, it reads as sleep.
        fixtures.execs[10] = "/bin/sleep"
        fixtures.signatures = [10: signed("com.apple.sleep"), 11: signed("dev.example.tool"), 12: signed("com.apple.sleep")]
        let reader = cached(fixtures)

        _ = reader.codeSignature(of: started(10), executablePath: executable.path)
        XCTAssertEqual(reader.codeSignature(of: started(11), executablePath: executable.path), signed("dev.example.tool"))
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 11), 1, "the read of the other image left no entry")

        // pid 12 no longer runs the tool, so the tool's entry does not answer for it.
        fixtures.execs[12] = "/bin/sleep"
        XCTAssertEqual(reader.codeSignature(of: started(12), executablePath: executable.path), signed("com.apple.sleep"))
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 12), 1)
        XCTAssertEqual(reader.codeSignature(of: started(13), executablePath: executable.path), signed("dev.example.tool"))
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 13), 0, "the entry still serves processes running the tool")
    }

    func testAProcessStartedBeforeTheFileChangedNeitherFillsNorUsesTheEntry() throws {
        let executable = folder.appendingPathComponent("tool")
        let older = ProcessIdentity(pid: 10, startTime: microsecondsNow() - 60_000_000)
        // Updated after pid 10 started, so pid 10 may still run the version this file replaced.
        try Data("v2".utf8).write(to: executable)
        let fixtures = FixtureSignalReaders()
        fixtures.signatures = [10: signed("dev.example.tool.v1"), 11: signed("dev.example.tool.v2")]
        let reader = cached(fixtures)

        XCTAssertEqual(reader.codeSignature(of: older, executablePath: executable.path), signed("dev.example.tool.v1"))
        XCTAssertEqual(reader.codeSignature(of: started(11), executablePath: executable.path), signed("dev.example.tool.v2"))
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 11), 1, "the older process's read left no entry")

        // The entry the newer process filled does not describe the older one either.
        XCTAssertEqual(reader.codeSignature(of: older, executablePath: executable.path), signed("dev.example.tool.v1"))
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 10), 2)
        _ = reader.codeSignature(of: started(12), executablePath: executable.path)
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 12), 0, "a process launched from the current file hits")
    }

    func testFailuresAndUnstampableFilesAreNotCached() throws {
        let executable = folder.appendingPathComponent("tool")
        try Data("v1".utf8).write(to: executable)
        let fixtures = FixtureSignalReaders()
        let reader = cached(fixtures)

        // pid 10 has no fixture, so it reads as exited; that says nothing about the file.
        XCTAssertEqual(reader.codeSignature(of: started(10), executablePath: executable.path), .unavailable(.processExited, source: .codeSigning))
        fixtures.signatures[10] = signed("dev.example.tool")
        XCTAssertEqual(reader.codeSignature(of: started(10), executablePath: executable.path), signed("dev.example.tool"))

        let deleted = folder.appendingPathComponent("deleted").path
        _ = reader.codeSignature(of: started(10), executablePath: deleted)
        _ = reader.codeSignature(of: started(10), executablePath: deleted)
        _ = reader.codeSignature(of: started(10), executablePath: nil)
        XCTAssertEqual(fixtures.calls(.codeSignature, pid: 10), 5)
    }

    private func cached(_ fixtures: FixtureSignalReaders) -> CachedCodeSignatureReader {
        CachedCodeSignatureReader(reader: fixtures, check: { fixtures.check($0, executablePath: $1) })
    }

    func testSigningInformationMapsToTeamIdentifierAndPlatformBinary() {
        let thirdParty = SecCodeSignatureReader.signature(from: [
            kSecCodeInfoIdentifier as String: "com.example.App",
            kSecCodeInfoTeamIdentifier as String: "ABCDE12345"
        ])
        XCTAssertEqual(thirdParty, CodeSignature(signingID: "com.example.App", teamID: "ABCDE12345", isPlatformBinary: false))

        let platform = SecCodeSignatureReader.signature(from: [
            kSecCodeInfoIdentifier as String: "com.apple.xpc.launchd",
            kSecCodeInfoPlatformIdentifier as String: NSNumber(value: 26)
        ])
        XCTAssertEqual(platform, CodeSignature(signingID: "com.apple.xpc.launchd", teamID: nil, isPlatformBinary: true))

        let unsigned = SecCodeSignatureReader.signature(from: [:])
        XCTAssertFalse(unsigned.isSigned)
        XCTAssertFalse(unsigned.isPlatformBinary)
    }

    func testTheTeamNameComesFromTheLeafCertificateOnlyWhenItNamesTheSignaturesTeam() {
        XCTAssertEqual(SecCodeSignatureReader.teamName(subject: "Developer ID Application: Google LLC (EQHXZ8M8AV)", teamID: "EQHXZ8M8AV"), "Google LLC")
        XCTAssertEqual(SecCodeSignatureReader.teamName(subject: "Apple Development: Jane Doe: Tools (ABCDE12345)", teamID: "ABCDE12345"), "Jane Doe: Tools")
        XCTAssertNil(SecCodeSignatureReader.teamName(subject: "Developer ID Application: Other (ZZZZZ99999)", teamID: "ABCDE12345"))
        XCTAssertNil(SecCodeSignatureReader.teamName(subject: "Apple Mac OS Application Signing", teamID: "ABCDE12345"))
        XCTAssertNil(SecCodeSignatureReader.teamName(subject: "Software Signing", teamID: nil))
        XCTAssertNil(SecCodeSignatureReader.teamName(subject: "Developer ID Application:  (ABCDE12345)", teamID: "ABCDE12345"))
    }

    func testSecurityErrorsMapToReasons() {
        XCTAssertEqual(SecCodeSignatureReader.failure(100_000 + ESRCH), .processExited)
        XCTAssertEqual(SecCodeSignatureReader.failure(errSecCSNoSuchCode), .processExited)
        XCTAssertEqual(SecCodeSignatureReader.failure(100_000 + EPERM), .denied)
        XCTAssertEqual(SecCodeSignatureReader.failure(errSecCSUnsigned), .securityError(errSecCSUnsigned))
        XCTAssertEqual(SecCodeSignatureReader.failure(errSecCSStaticCodeChanged),
                       .unexpectedResult("the executable on disk is not the one the process runs"))
    }

    func testSigningInformationIsPublishedOnlyWhenTheFileAndTheRunningCodeAgree() {
        let signed = SecCodeSignatureReader.kernelSigned | 0x1
        let unsigned: UInt32 = 0
        // A signed file that matches the running code, and unsigned code from an unsigned file.
        XCTAssertNil(SecCodeSignatureReader.runningImageFailure(validity: errSecSuccess, kernelStatus: signed))
        XCTAssertNil(SecCodeSignatureReader.runningImageFailure(validity: errSecCSUnsigned, kernelStatus: unsigned))
        // An unsigned file renamed over signed running code, and the converse.
        XCTAssertEqual(SecCodeSignatureReader.runningImageFailure(validity: errSecCSUnsigned, kernelStatus: signed),
                       .unexpectedResult("the process runs signed code but the executable on disk is unsigned"))
        XCTAssertEqual(SecCodeSignatureReader.runningImageFailure(validity: errSecSuccess, kernelStatus: unsigned),
                       .unexpectedResult("the process runs unsigned code but the executable on disk is signed"))
        // Without the kernel's status, neither answer is shown to describe the running code.
        for validity in [errSecSuccess, errSecCSUnsigned] {
            XCTAssertEqual(SecCodeSignatureReader.runningImageFailure(validity: validity, kernelStatus: nil),
                           .unexpectedResult("the kernel did not report the running code's status"))
        }
        // A file replaced by another signed one, or any other failed check, keeps its own reason.
        XCTAssertEqual(SecCodeSignatureReader.runningImageFailure(validity: errSecCSStaticCodeChanged, kernelStatus: signed),
                       .unexpectedResult("the executable on disk is not the one the process runs"))
        XCTAssertEqual(SecCodeSignatureReader.runningImageFailure(validity: errSecCSGuestInvalid, kernelStatus: unsigned),
                       .securityError(errSecCSGuestInvalid))
        XCTAssertEqual(SecCodeSignatureReader.runningImageFailure(validity: 100_000 + ESRCH, kernelStatus: nil), .processExited)
    }

    func testAnExecutableIsTrustedOnlyWithAnExpectedTeamsDeveloperIDSignature() throws {
        func signer(_ path: String) -> ExecutableSigner {
            SecCodeSignatureReader.signer(ofExecutable: path, teams: DockerCLI.trustedTeams)
        }
        let script = folder.appendingPathComponent("script").path
        try "#!/bin/sh\n".write(toFile: script, atomically: true, encoding: .utf8)
        XCTAssertEqual(signer(script), .unsigned)
        XCTAssertEqual(signer("/bin/ls"), .otherSigner, "validly signed, by Apple")
        guard case .unverified = signer(folder.appendingPathComponent("missing").path) else {
            return XCTFail("a file that is not there")
        }
        // A signed program changed after it was signed.
        let changed = folder.appendingPathComponent("changed")
        var data = try Data(contentsOf: URL(fileURLWithPath: "/bin/ls"))
        data[data.count / 4] ^= 0xFF
        data[data.count * 3 / 4] ^= 0xFF
        try data.write(to: changed)
        XCTAssertNotEqual(signer(changed.path), .trusted)
        XCTAssertNotEqual(signer(changed.path), .otherSigner)

        // The team is read from the certificate, under Apple's Developer ID chain.
        XCTAssertEqual(SecCodeSignatureReader.developerIDRequirement(teams: ["EXAMPLE123", "EXAMPLE456"]),
                       "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists "
                           + "and certificate leaf[field.1.2.840.113635.100.6.1.13] exists "
                           + "and (certificate leaf[subject.OU] = \"EXAMPLE123\" or certificate leaf[subject.OU] = \"EXAMPLE456\")")
    }

    func testAnExitedProcessHasNoSignature() throws {
        // A PID above the kernel's maximum never exists.
        let signal = SecCodeSignatureReader().codeSignature(of: ProcessIdentity(pid: 99_999_999, startTime: 0), executablePath: nil)
        XCTAssertEqual(signal, .unavailable(.processExited, source: .codeSigning))
    }

    /// A process that started a second from now, after any file the test has written so far.
    private func started(_ pid: pid_t) -> ProcessIdentity {
        ProcessIdentity(pid: pid, startTime: microsecondsNow() + 1_000_000)
    }

    private func microsecondsNow() -> UInt64 {
        UInt64(Date().timeIntervalSince1970 * 1_000_000)
    }

    private func signed(_ identifier: String) -> Signal<CodeSignature> {
        .value(CodeSignature(signingID: identifier, teamID: "ABCDE12345", isPlatformBinary: false), source: .codeSigning)
    }
}
