import AppKit
import SubsetCore
import SwiftUI

/// The Command Line section below the app list: the one-line setup for the `subset` command, and an example for each
/// command an installed app bundles, each with a Copy button, and a link to its agent instructions. The app never runs
/// the setup itself.
struct CommandLineSection: View {
    @ObservedObject var model: AppListModel

    private var examples: [HelperExample] {
        HelperExamples.examples(apps: model.catalog?.apps ?? [], installed: model.installed)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Command Line").font(.headline)
            copyLine("Set up:", HelperExamples.setupCommand, help: "Installs the subset command with npm (needs Node.js)")
            ForEach(examples) { example in
                HStack(spacing: 8) {
                    copyLine("\(example.appName):", example.example, help: "An example of the command \(example.appName) declares in the catalog")
                    Link("Agent instructions", destination: example.guide)
                        .font(.caption)
                        .help("Open the instructions for agents in the README")
                        .accessibilityLabel("Agent instructions for subset \(example.command)")
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func copyLine(_ label: String, _ command: String, help: String) -> some View {
        HStack(spacing: 8) {
            Text(label).font(.caption).foregroundStyle(.secondary)
            Text(command).font(.system(.caption, design: .monospaced)).textSelection(.enabled).help(help)
            Button("Copy") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(command, forType: .string)
            }
            .controlSize(.small)
            .accessibilityLabel("Copy \(command)")
        }
    }
}
