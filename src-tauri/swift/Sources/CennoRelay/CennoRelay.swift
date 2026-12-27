// CennoRelay — Mac side of the cenno companion relay, over the user's private
// CloudKit database.
//
// Each published prompt is one ordered Task:
//
//   save the record → poll it for a companion's answer → blank it → delete it
//
// Keeping that in one task means a prompt answered on the Mac within
// milliseconds can never have its cleanup overtake its own creation.
//
// Polling, not a CKSubscription: pushes would need an aps-environment
// entitlement and an NSApplication delegate hook that Tauri owns, and a prompt
// is only ever live for minutes.
//
// FFI:
//   cenno_relay_available() -> Bool
//   cenno_relay_set_answer_callback(cb)      cb(record_name, answer_json)
//   cenno_relay_publish(record_name, payload_json, targets, grace_secs, timeout_secs)
//   cenno_relay_finish(record_name, state)   "answered" | "timed_out"
//   cenno_relay_sweep_expired()
//
// Every call returns immediately. CloudKit errors go to stderr, never fatal.

import CloudKit
import Foundation
import Security

// MARK: - Constants

private let containerID = "iCloud.app.cenno"
private let zoneID = CKRecordZone.ID(zoneName: "Prompts", ownerName: CKCurrentUserDefaultName)
private let recordType = "Prompt"

/// How often to look for an answer while a companion may still show the prompt,
/// and once it has expired there (a detail view left open can still submit).
private let livePollSeconds: TimeInterval = 3
private let expiredPollSeconds: TimeInterval = 30
/// How long the blanked record stays. The companion's subscription fires on
/// updates, not deletions, so this update is what clears it from the phone.
private let tombstoneSeconds: TimeInterval = 60

private func log(_ message: String) {
    FileHandle.standardError.write(Data("[CennoRelay] \(message)\n".utf8))
}

// MARK: - CloudKit availability gate

// Constructing CKContainer(identifier:) for a container the app isn't entitled
// to raises an Objective-C exception that Swift `do/catch` cannot catch — it
// traps and crashes the whole process. Ad-hoc/unsigned local builds have no
// `com.apple.developer.icloud-container-identifiers` entitlement, so we must
// check for it BEFORE ever touching CKContainer. Result is cached: entitlements
// don't change over a process's lifetime.
private let cloudKitAvailable: Bool = {
    guard let task = SecTaskCreateFromSelf(nil) else { return false }
    let key = "com.apple.developer.icloud-container-identifiers" as CFString
    guard let value = SecTaskCopyValueForEntitlement(task, key, nil) else { return false }
    if let ids = value as? [String] { return ids.contains(containerID) }
    return false
}()

private func database() -> CKDatabase {
    CKContainer(identifier: containerID).privateCloudDatabase
}

private func sleep(_ seconds: TimeInterval) async {
    try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
}

/// Worth another try: the network or the service, not the account or the data.
private func isTransient(_ error: Error) -> Bool {
    switch (error as? CKError)?.code {
    case .networkUnavailable, .networkFailure, .serviceUnavailable,
         .requestRateLimited, .zoneBusy:
        return true
    default:
        return false
    }
}

// MARK: - Relay

public typealias AnswerCallback = @convention(c) (UnsafePointer<CChar>, UnsafePointer<CChar>) -> Void

private struct Prompt: Sendable {
    let name: String
    let payload: String
    let targets: String
    let graceSecs: Int64
    let createdAt: Date
    let expiresAt: Date

    var recordID: CKRecord.ID { CKRecord.ID(recordName: name, zoneID: zoneID) }
}

/// Shared state between the FFI entry points (any thread) and the per-prompt
/// tasks. A lock rather than an actor, because `finish` must be recorded before
/// the FFI call returns to stay ordered after its `publish`.
private final class Relay: @unchecked Sendable {
    static let shared = Relay()

    private let lock = NSLock()
    /// Prompts with a running task.
    private var live: Set<String> = []
    /// Final state of the live prompts that have settled.
    private var settled: [String: String] = [:]
    private var zoneReady = false
    private var callback: AnswerCallback?

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    func setCallback(_ cb: @escaping AnswerCallback) { locked { callback = cb } }

    func publish(_ prompt: Prompt) {
        locked { _ = live.insert(prompt.name) }
        Task.detached { await self.run(prompt) }
    }

    /// No-op for a prompt that was never published.
    func finish(_ name: String, state: String) {
        locked { if live.contains(name) { settled[name] = state } }
    }

    private func settledState(_ name: String) -> String? {
        locked { settled[name] }
    }

    private func run(_ prompt: Prompt) async {
        let db = database()
        defer {
            locked {
                live.remove(prompt.name)
                settled[prompt.name] = nil
            }
        }

        // Settled before the upload began: nothing needs to leave this Mac.
        while true {
            guard settledState(prompt.name) == nil, Date() < prompt.expiresAt else { return }
            do {
                try await save(prompt, db: db)
                break
            } catch {
                log("publishing \(prompt.name) failed: \(error)")
                guard isTransient(error) else { return }
                await pause(prompt.name, for: 10)
            }
        }

        var delivered = false
        while settledState(prompt.name) == nil {
            if !delivered, let answer = await fetchAnswer(prompt, db: db) {
                delivered = true
                if let cb = locked({ callback }) {
                    prompt.name.withCString { name in answer.withCString { cb(name, $0) } }
                }
                // The registry settles the prompt and calls `finish` for us.
                continue
            }
            let interval = Date() < prompt.expiresAt ? livePollSeconds : expiredPollSeconds
            await pause(prompt.name, for: delivered ? 1 : interval)
        }

        await withdraw(prompt, state: settledState(prompt.name) ?? "timed_out", db: db)
    }

    /// Sleep in short slices so a prompt settled on the Mac leaves the phone
    /// promptly instead of after a whole polling interval.
    private func pause(_ name: String, for seconds: TimeInterval) async {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end, settledState(name) == nil {
            await sleep(0.5)
        }
    }

    private func save(_ prompt: Prompt, db: CKDatabase) async throws {
        if !locked({ zoneReady }) {
            _ = try await db.modifyRecordZones(
                saving: [CKRecordZone(zoneID: zoneID)], deleting: [])
            locked { zoneReady = true }
        }
        let record = CKRecord(recordType: recordType, recordID: prompt.recordID)
        record["prompt_id"]  = prompt.name
        record["payload"]    = prompt.payload
        record["targets"]    = prompt.targets
        record["grace_s"]    = prompt.graceSecs
        record["state"]      = "pending"
        record["created_at"] = prompt.createdAt
        record["expires_at"] = prompt.expiresAt
        _ = try await db.save(record)
    }

    private func fetchAnswer(_ prompt: Prompt, db: CKDatabase) async -> String? {
        do {
            let record = try await db.record(for: prompt.recordID)
            guard record["state"] as? String == "answered" else { return nil }
            return record["answer"] as? String
        } catch {
            log("checking \(prompt.name) failed: \(error)")
            return nil
        }
    }

    /// Blank the record so companions drop the prompt, then delete it. Quitting
    /// in between leaves only an empty record, which the next sweep removes.
    private func withdraw(_ prompt: Prompt, state: String, db: CKDatabase) async {
        let blank = CKRecord(recordType: recordType, recordID: prompt.recordID)
        blank["state"]      = state
        blank["payload"]    = ""
        blank["answer"]     = ""
        blank["expires_at"] = Date()
        do {
            // .changedKeys overwrites without a change tag, so a companion
            // writing at the same moment cannot make this fail.
            _ = try await db.modifyRecords(saving: [blank], deleting: [], savePolicy: .changedKeys)
            await sleep(tombstoneSeconds)
        } catch {
            log("withdrawing \(prompt.name) failed: \(error)")
        }
        do {
            _ = try await db.deleteRecord(withID: prompt.recordID)
        } catch {
            log("deleting \(prompt.name) failed: \(error)")
        }
    }

    func sweepExpired() async {
        let db = database()
        let query = CKQuery(
            recordType: recordType,
            predicate: NSPredicate(format: "expires_at < %@", Date() as CVarArg))
        do {
            var page = try await db.records(matching: query, inZoneWith: zoneID, desiredKeys: [])
            while true {
                let ids = page.matchResults.map(\.0)
                    .filter { id in locked { !live.contains(id.recordName) } }
                if !ids.isEmpty {
                    _ = try await db.modifyRecords(saving: [], deleting: ids)
                }
                guard let cursor = page.queryCursor else { return }
                page = try await db.records(continuingMatchFrom: cursor, desiredKeys: [])
            }
        } catch let error as CKError where error.code == .zoneNotFound {
            // Nothing was ever published from this account.
        } catch {
            log("sweep failed: \(error)")
        }
    }
}

// MARK: - FFI

@_cdecl("cenno_relay_available")
public func cenno_relay_available() -> Bool { cloudKitAvailable }

@_cdecl("cenno_relay_set_answer_callback")
public func cenno_relay_set_answer_callback(callback: @escaping AnswerCallback) {
    Relay.shared.setCallback(callback)
}

@_cdecl("cenno_relay_publish")
public func cenno_relay_publish(
    record_name:  UnsafePointer<CChar>,
    payload_json: UnsafePointer<CChar>,
    targets:      UnsafePointer<CChar>,
    grace_secs:   Int64,
    timeout_secs: Int64
) {
    guard cloudKitAvailable else { return }
    let now = Date()
    Relay.shared.publish(Prompt(
        name: String(cString: record_name),
        payload: String(cString: payload_json),
        targets: String(cString: targets),
        graceSecs: grace_secs,
        createdAt: now,
        expiresAt: now.addingTimeInterval(TimeInterval(timeout_secs) + 30)))
}

@_cdecl("cenno_relay_finish")
public func cenno_relay_finish(
    record_name: UnsafePointer<CChar>,
    state: UnsafePointer<CChar>
) {
    guard cloudKitAvailable else { return }
    Relay.shared.finish(String(cString: record_name), state: String(cString: state))
}

@_cdecl("cenno_relay_sweep_expired")
public func cenno_relay_sweep_expired() {
    guard cloudKitAvailable else { return }
    Task.detached { await Relay.shared.sweepExpired() }
}
