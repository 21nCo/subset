import AppKit
import Carbon.HIToolbox
import Foundation

@MainActor
final class RegionCaptureController {
    enum Mode {
        case area
        case window
        case scrolling
        case recording
        case text

        var instruction: String {
            switch self {
            case .area: "Drag to select capture area"
            case .window: "Click a window to capture it"
            case .scrolling: "Select only the scrollable content"
            case .recording: "Drag to select recording area"
            case .text: "Drag around the text to recognize"
            }
        }
    }

    private var panels: [NSPanel] = []
    private var completion: ((CGRect?) -> Void)?
    private let selectionShortcuts = GlobalShortcutMonitor()
    private var fullscreenCapturesInProgress = 0
    private var deferredSelection: (mode: Mode, completion: (CGRect?) -> Void)?
    /// Changes on every cancel, so a finished selection's delayed callback can tell it is stale.
    private var selectionGeneration = 0
    private let screenCaptureService: ScreenCaptureService
    private let onWillShowSelection: () -> Void

    init(screenCaptureService: ScreenCaptureService, onWillShowSelection: @escaping () -> Void) {
        self.screenCaptureService = screenCaptureService
        self.onWillShowSelection = onWillShowSelection
    }

    /// An area or a window is being selected, was just selected, or will be once a full-screen capture ends.
    var isSelecting: Bool { completion != nil || !panels.isEmpty || deferredSelection != nil }

    func select(mode: Mode, completion: @escaping (CGRect?) -> Void) {
        guard fullscreenCapturesInProgress == 0 else {
            deferredSelection = (mode, completion)
            return
        }
        cancel()
        let screens = NSScreen.screens
        guard !screens.isEmpty else {
            completion(nil)
            return
        }
        self.completion = completion
        onWillShowSelection()

        // Catch Escape for the duration of selection without transferring keyboard focus.
        let escape = ShortcutRegistration(id: 0, name: "Cancel Selection", keyCode: UInt32(kVK_Escape), modifiers: 0) { [weak self] in
            self?.finish(nil)
        }
        let escapeAvailable = selectionShortcuts.start([escape], options: OptionBits(kEventHotKeyExclusive)).isEmpty
        let instruction = escapeAvailable ? mode.instruction : "\(mode.instruction) · Right-click to cancel"

        for screen in screens {
            let panel = Self.makeOverlayPanel(for: screen)
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.level = .screenSaver
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
            panel.hasShadow = false
            panel.ignoresMouseEvents = false
            panel.hidesOnDeactivate = false

            let view = RegionSelectionView(mode: mode, instruction: instruction)
            // A capture targets one display, so a window spanning displays is clipped to this one.
            let screenFrame = screen.frame
            view.resolveWindow = { [weak self] point in
                guard let rect = self?.screenCaptureService.windowRect(at: point)?.intersection(screenFrame),
                      !rect.isNull, !rect.isEmpty else { return nil }
                return rect
            }
            view.onComplete = { [weak self] rect in self?.finish(rect) }
            view.onCancel = { [weak self] in self?.finish(nil) }
            panel.contentView = view
            panels.append(panel)
            panel.orderFrontRegardless()
        }
    }

    /// An overlay panel covering exactly `screen`. The panel is created without the `screen:`
    /// initializer argument: with it, AppKit treats the content rect as relative to that
    /// screen's origin, so the global `screen.frame` would be offset a second time and the
    /// overlay would miss every display except the one at the global origin.
    static func makeOverlayPanel(for screen: NSScreen) -> NSPanel {
        makeOverlayPanel(frame: screen.frame)
    }

    /// `frame` is in global Cocoa coordinates, so it is applied as is rather than through
    /// `init(..., screen:)`, which treats the rect as relative to that screen.
    static func makeOverlayPanel(frame: CGRect) -> NSPanel {
        let panel = SelectionPanel(
            contentRect: frame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.setFrame(frame, display: false)
        return panel
    }

    func beginFullscreenCapture() -> Set<CGWindowID> {
        fullscreenCapturesInProgress += 1
        deferredSelection = nil
        let overlayWindowIDs = Set(panels.compactMap { CGWindowID(exactly: $0.windowNumber) })
        if completion != nil { cancel() }
        return overlayWindowIDs
    }

    // A selection requested during a fullscreen capture opens after the frame is ready.
    func endFullscreenCapture() {
        fullscreenCapturesInProgress -= 1
        guard fullscreenCapturesInProgress == 0, let deferredSelection else { return }
        self.deferredSelection = nil
        select(mode: deferredSelection.mode, completion: deferredSelection.completion)
    }

    private func hidePanels() {
        selectionShortcuts.stop()
        panels.forEach { $0.orderOut(nil) }
        completion = nil
    }

    private func cancel() {
        hidePanels()
        panels = []
        selectionGeneration &+= 1
    }

    private func finish(_ rect: CGRect?) {
        guard let callback = completion else { return }
        hidePanels()
        // Retain the closing panels until the compositor has removed them, so a fullscreen
        // shortcut during this transition can exclude them without cancelling the selection.
        // A selection started in the meantime cancels this one, so its delayed result is dropped
        // instead of capturing or recording under the new overlay.
        let generation = selectionGeneration
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
            guard let self, self.selectionGeneration == generation else { return }
            self.panels = []
            callback(rect)
        }
    }
}

/// Keep the foreground app's keyboard focus when the overlay appears or receives a click.
private final class SelectionPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private final class RegionSelectionView: NSView {
    let mode: RegionCaptureController.Mode
    let instruction: String
    var onComplete: ((CGRect) -> Void)?
    var onCancel: (() -> Void)?
    var resolveWindow: ((CGPoint) -> CGRect?)?

    private var dragStart: CGPoint?
    private var currentPoint: CGPoint?
    private var snappedGlobalRect: CGRect?
    /// Pointer position for the crosshair, in view coordinates; nil while the pointer is on
    /// another display.
    private var crosshairPoint: CGPoint?
    private var tracking: NSTrackingArea?

    init(mode: RegionCaptureController.Mode, instruction: String) {
        self.mode = mode
        self.instruction = instruction
        super.init(frame: .zero)
        wantsLayer = true
    }

    required init?(coder: NSCoder) { nil }
    /// The overlay handles the initial click even though it never becomes key.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let next = NSTrackingArea(rect: bounds, options: [.activeAlways, .mouseMoved, .mouseEnteredAndExited, .inVisibleRect], owner: self)
        addTrackingArea(next)
        tracking = next
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        // Start the crosshair at the pointer, on the display the pointer is on.
        guard let window else { return }
        let point = convert(window.mouseLocationOutsideOfEventStream, from: nil)
        crosshairPoint = bounds.contains(point) ? point : nil
    }

    override func mouseEntered(with event: NSEvent) {
        moveCrosshair(to: convert(event.locationInWindow, from: nil))
    }

    override func mouseExited(with event: NSEvent) {
        moveCrosshair(to: nil)
    }

    /// Redraws only the old and new crosshair lines, not the whole display.
    private func moveCrosshair(to point: CGPoint?) {
        for old in [crosshairPoint, point].compactMap({ $0 }) {
            setNeedsDisplay(CGRect(x: bounds.minX, y: old.y - 2, width: bounds.width, height: 4))
            setNeedsDisplay(CGRect(x: old.x - 2, y: bounds.minY, width: 4, height: bounds.height))
        }
        crosshairPoint = point
    }

    override func mouseMoved(with event: NSEvent) {
        moveCrosshair(to: convert(event.locationInWindow, from: nil))
        guard mode == .window else { return }
        let global = window?.convertPoint(toScreen: event.locationInWindow) ?? event.locationInWindow
        snappedGlobalRect = resolveWindow?(global)
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        if mode == .window {
            // Resolve at the click point: the pointer may not have moved since the overlay opened.
            let global = window?.convertPoint(toScreen: event.locationInWindow) ?? event.locationInWindow
            if let rect = resolveWindow?(global) { onComplete?(rect) }
            return
        }
        dragStart = event.locationInWindow
        currentPoint = event.locationInWindow
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        // One panel covers one display and a capture targets one display, so keep the
        // selection on the display where the drag started.
        let point = event.locationInWindow
        currentPoint = CGPoint(x: min(max(point.x, bounds.minX), bounds.maxX), y: min(max(point.y, bounds.minY), bounds.maxY))
        crosshairPoint = currentPoint
        needsDisplay = true
    }

    override func mouseUp(with event: NSEvent) {
        guard let localRect = normalizedSelection, localRect.width >= 4, localRect.height >= 4 else { return }
        let origin = window?.convertPoint(toScreen: localRect.origin) ?? localRect.origin
        onComplete?(CGRect(origin: origin, size: localRect.size))
    }

    override func rightMouseDown(with event: NSEvent) {
        onCancel?()
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        NSColor.black.withAlphaComponent(0.52).setFill()
        bounds.fill()

        let selection: CGRect? = {
            if mode == .window, let snappedGlobalRect, let window {
                return CGRect(origin: window.convertPoint(fromScreen: snappedGlobalRect.origin), size: snappedGlobalRect.size)
            }
            return normalizedSelection
        }()

        if let selection {
            NSGraphicsContext.current?.saveGraphicsState()
            NSGraphicsContext.current?.compositingOperation = .clear
            selection.fill()
            NSGraphicsContext.current?.restoreGraphicsState()
            NSColor.white.withAlphaComponent(0.95).setStroke()
            let border = NSBezierPath(rect: selection.insetBy(dx: -0.5, dy: -0.5))
            border.lineWidth = 1
            border.stroke()
            drawDimensions(for: selection)
        }

        drawInstruction(selection: selection)
        if let crosshairPoint { drawCrosshair(at: crosshairPoint) }
    }

    private var normalizedSelection: CGRect? {
        guard let dragStart, let currentPoint else { return nil }
        return CGRect(
            x: min(dragStart.x, currentPoint.x),
            y: min(dragStart.y, currentPoint.y),
            width: abs(currentPoint.x - dragStart.x),
            height: abs(currentPoint.y - dragStart.y)
        )
    }

    private func drawInstruction(selection: CGRect?) {
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 14, weight: .semibold),
            .foregroundColor: NSColor.white
        ]
        let text = NSAttributedString(string: instruction, attributes: attributes)
        let size = text.size()
        let x = selection.map { $0.midX - size.width / 2 } ?? bounds.midX - size.width / 2
        let y = selection.map { max(24, $0.minY - 44) } ?? bounds.midY - 18
        let bubble = CGRect(x: x - 14, y: y - 9, width: size.width + 28, height: size.height + 18)
        NSColor.black.withAlphaComponent(0.78).setFill()
        NSBezierPath(roundedRect: bubble, xRadius: 10, yRadius: 10).fill()
        text.draw(at: CGPoint(x: x, y: y))
    }

    private func drawDimensions(for rect: CGRect) {
        let value = "\(Int(rect.width)) × \(Int(rect.height))"
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium),
            .foregroundColor: NSColor.white
        ]
        let text = NSAttributedString(string: value, attributes: attributes)
        let size = text.size()
        let bubble = CGRect(x: rect.maxX - size.width - 12, y: rect.maxY + 7, width: size.width + 12, height: size.height + 6)
        NSColor.black.withAlphaComponent(0.76).setFill()
        NSBezierPath(roundedRect: bubble, xRadius: 5, yRadius: 5).fill()
        text.draw(at: CGPoint(x: bubble.minX + 6, y: bubble.minY + 3))
    }

    private func drawCrosshair(at point: CGPoint) {
        NSColor.white.withAlphaComponent(0.6).setStroke()
        let path = NSBezierPath()
        path.move(to: CGPoint(x: 0, y: point.y))
        path.line(to: CGPoint(x: bounds.maxX, y: point.y))
        path.move(to: CGPoint(x: point.x, y: 0))
        path.line(to: CGPoint(x: point.x, y: bounds.maxY))
        path.lineWidth = 0.5
        path.stroke()
    }
}
