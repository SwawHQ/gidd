// Bun on Windows truncates both child exit codes and its own exit code to 8 bits.
// Load this module only under Bun. Keep spawn, inherited stdio and cancellation in JS.
import { dlopen, ptr } from 'bun:ffi';

const { symbols } = dlopen('kernel32.dll', {
  OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'ptr' },
  GetExitCodeProcess: { args: ['ptr', 'ptr'], returns: 'i32' },
  CloseHandle: { args: ['ptr'], returns: 'i32' },
  ExitProcess: { args: ['u32'], returns: 'void' },
});

// Hold the child's handle from spawn until close, even for short-lived processes.
export function observe(pid) {
  const handle = symbols.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid);
  return function readAndClose() {
    const result = new Uint32Array(1);
    try {
      if (!handle || !symbols.GetExitCodeProcess(handle, ptr(result))) throw new Error('process_exit_unknown');
      return result[0];
    } finally {
      if (handle) symbols.CloseHandle(handle);
    }
  };
}

export function exit(code) {
  symbols.ExitProcess(code);
}
