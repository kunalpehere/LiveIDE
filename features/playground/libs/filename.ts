const extensionPattern = /^[a-zA-Z0-9_-]{0,32}$/;

export function formatFilename(filename: string, fileExtension: string): string {
  return fileExtension ? `${filename}.${fileExtension}` : filename;
}

export function validateFilename(filename: string, fileExtension: string): string | undefined {
  if (!filename.trim()) return "Enter a filename.";
  if (filename.includes("/") || filename.includes("\\") || filename.includes("\0") || filename === "." || filename === "..") {
    return "Enter a filename without path separators or reserved names.";
  }
  if (!extensionPattern.test(fileExtension)) return "Enter a valid extension without a dot.";
  const fullName = formatFilename(filename, fileExtension);
  if (fullName.endsWith(".")) return "Filenames cannot end with a dot.";
  if (fullName.length > 255) return "Filenames cannot exceed 255 characters.";
}

export function parseFilename(input: string, extensionInput = ""):
  { error: string } | { filename: string; fileExtension: string } {
  const name = input.trim();
  const extension = extensionInput.trim();
  const error = validateFilename(name, "");
  if (error) return { error };
  if (!extensionPattern.test(extension)) return { error: "Enter a valid extension without a dot." };

  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const suffix = name.slice(dot + 1);
    if (extension && suffix.toLowerCase() !== extension.toLowerCase()) {
      return { error: "The filename already has a different extension. Clear the Extension field to keep it." };
    }
    if (suffix && extensionPattern.test(suffix)) {
      return { filename: name.slice(0, dot), fileExtension: suffix };
    }
  } else if (name.startsWith(".") && extension) {
    return { error: "Clear the Extension field to keep this hidden filename, or enter the full name in Filename." };
  }
  const combinedError = validateFilename(name, extension);
  return combinedError ? { error: combinedError } : { filename: name, fileExtension: extension };
}
