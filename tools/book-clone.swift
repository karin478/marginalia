import Darwin

// Require a copy-on-write clone. A full copy of a large scan is never a fallback.
guard CommandLine.arguments.count == 3 else { exit(2) }
let source = open(CommandLine.arguments[1], O_RDONLY | O_NOFOLLOW)
guard source >= 0 else { exit(3) }
defer { close(source) }
var info = stat()
guard fstat(source, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else { exit(4) }
guard fclonefileat(source, AT_FDCWD, CommandLine.arguments[2], 0) == 0 else { exit(5) }
