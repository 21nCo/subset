import CoreGraphics
import Foundation

/// What an export would silently lose, read from the document itself.
enum PDFSignatureStatus: Equatable {
    case unsigned
    case signed
    /// The parts that would tell are missing, contradictory or too large to check.
    case uncertain

    private static let fieldLimit = 100_000

    static func check(data: Data, document: CGPDFDocument?) -> PDFSignatureStatus {
        // A signature lists the bytes it covers in the clear, even when the rest of the file is compressed.
        let hasByteRange = data.range(of: Data("/ByteRange".utf8)) != nil
        guard let catalog = document?.catalog else {
            return .uncertain
        }

        var permissions: CGPDFDictionaryRef?
        if CGPDFDictionaryGetDictionary(catalog, "Perms", &permissions), let permissions,
           CGPDFDictionaryGetCount(permissions) > 0 {
            return .signed
        }

        var form: CGPDFDictionaryRef?
        guard CGPDFDictionaryGetDictionary(catalog, "AcroForm", &form), let form else {
            return hasByteRange ? .uncertain : .unsigned
        }

        var fields: CGPDFArrayRef?
        if CGPDFDictionaryGetArray(form, "Fields", &fields), let fields {
            var pending = dictionaries(in: fields).map { (field: $0, isSignature: false) }
            var visited = 0
            while let (field, inherited) = pending.popLast() {
                visited += 1
                // Also ends the walk when a malformed form refers back to itself.
                guard visited <= fieldLimit else {
                    return .uncertain
                }

                var type: UnsafePointer<CChar>?
                var isSignature = inherited
                if CGPDFDictionaryGetName(field, "FT", &type), let type {
                    isSignature = String(cString: type) == "Sig"
                }
                var value: CGPDFDictionaryRef?
                if isSignature, CGPDFDictionaryGetDictionary(field, "V", &value) {
                    return .signed
                }
                var children: CGPDFArrayRef?
                if CGPDFDictionaryGetArray(field, "Kids", &children), let children {
                    pending += dictionaries(in: children).map { (field: $0, isSignature: isSignature) }
                }
            }
        }

        // Bit 1 of SigFlags says the document holds at least one signature.
        var flags: CGPDFInteger = 0
        let claimsSignature = CGPDFDictionaryGetInteger(form, "SigFlags", &flags) && flags & 1 != 0
        return hasByteRange || claimsSignature ? .uncertain : .unsigned
    }

    private static func dictionaries(in array: CGPDFArrayRef) -> [CGPDFDictionaryRef] {
        (0 ..< CGPDFArrayGetCount(array)).compactMap { index in
            var dictionary: CGPDFDictionaryRef?
            return CGPDFArrayGetDictionary(array, index, &dictionary) ? dictionary : nil
        }
    }
}

/// The text of the question asked before an export that loses a signature or protection.
enum ExportWarning {
    static func message(signature: PDFSignatureStatus, losesProtection: Bool) -> String? {
        var parts: [String] = []
        switch signature {
        case .signed:
            parts.append("This PDF is digitally signed. The exported copy is a changed file, so the signature in it will no longer be valid.")
        case .uncertain:
            parts.append("This PDF may be digitally signed. If it is, the signature will no longer be valid in the exported copy.")
        case .unsigned:
            break
        }
        if losesProtection {
            parts.append("This PDF is protected with a password or restrictions. The exported copy will not be: anyone who has it can open and change it.")
        }
        return parts.isEmpty ? nil : (parts + ["Your original PDF stays as it is."]).joined(separator: "\n\n")
    }
}
