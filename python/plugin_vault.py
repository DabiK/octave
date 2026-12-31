"""One non-interactive macOS Keychain operation. Binary key material uses pipes only."""

import ctypes as c
import re
import sys

SERVICE = b"org.octave.plugins.v1"
NOT_FOUND = -25300  # errSecItemNotFound


def main():
    op, account = sys.argv[1:]
    if op not in ("read", "save", "remove") or not re.fullmatch(r"[a-f0-9]{64}", account):
        return False
    account = account.encode("ascii")
    if op == "save":
        key = sys.stdin.buffer.read(33)
        if len(key) != 32:
            return False

    security = c.CDLL("/System/Library/Frameworks/Security.framework/Security")
    core = c.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    ref, size, data = c.c_void_p, c.c_uint32, c.c_char_p
    out = c.POINTER(ref)
    core.CFRelease.argtypes = [ref]
    core.CFRelease.restype = None

    def bind(name, *args):
        fn = getattr(security, name)
        fn.argtypes = args
        fn.restype = c.c_int32  # OSStatus
        return fn

    interaction = bind("SecKeychainSetUserInteractionAllowed", c.c_ubyte)
    default = bind("SecKeychainCopyDefault", out)
    identity = (ref, size, data, size, data)
    find = bind("SecKeychainFindGenericPassword", *identity, c.POINTER(size), out, out)
    add = bind("SecKeychainAddGenericPassword", *identity, size, data, out)
    update = bind("SecKeychainItemModifyAttributesAndData", ref, ref, size, data)
    delete = bind("SecKeychainItemDelete", ref)
    free = bind("SecKeychainItemFreeContent", ref, ref)

    chain, item, password, length = ref(), ref(), ref(), size()
    if interaction(0) or default(c.byref(chain)) or not chain:
        return False
    try:
        target = (chain, len(SERVICE), SERVICE, len(account), account)
        # Delete and update need the item reference, not its previous contents.
        contents = (c.byref(length), c.byref(password)) if op == "read" else (None, None)
        status = find(*target, *contents, c.byref(item))
        if status == NOT_FOUND and op == "save":
            return add(*target, len(key), key, None) == 0
        if status == NOT_FOUND and op == "remove":
            return True
        if status or not item:
            return False
        if op == "remove":
            return delete(item) == 0
        if op == "save":
            return update(item, None, len(key), key) == 0
        if not password or length.value != 32:
            return False
        sys.stdout.buffer.write(c.string_at(password, length.value))
        sys.stdout.buffer.flush()
        return True
    finally:
        if password:
            free(None, password)
        if item:
            core.CFRelease(item)
        core.CFRelease(chain)


if __name__ == "__main__":
    try:
        success = main()
    except Exception:
        success = False
    sys.exit(0 if success else 1)
