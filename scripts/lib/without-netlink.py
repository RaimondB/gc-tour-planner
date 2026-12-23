#!/usr/bin/env python3
# Copyright (C) 2026 Raimond Brookman and contributors
# SPDX-License-Identifier: GPL-3.0-or-later
"""Run a command that can't open netlink sockets: without-netlink.py <command> [args…]

Chromium watches the host's network interfaces over netlink. When any of them
changes, also one that has nothing to do with the page, it drops its connections
and pending requests fail with net::ERR_NETWORK_CHANGED. Every container that
starts or stops changes interfaces, so an e2e page could lose half its modules
because of unrelated work on the same host. Chromium has no switch for this, but
without netlink it assumes a fixed, working network, which is what a test wants.

A seccomp filter makes socket(AF_NETLINK, …) fail for the command and its
children only. It needs no privileges, but the command can't gain any either
(`sudo` fails), and listing the network interfaces fails too (in Node:
`os.networkInterfaces()`). On other systems the command just runs.
"""

import ctypes
import errno
import os
import platform
import struct
import sys

# machine: (audit architecture, number of the socket system call)
ARCH = {"x86_64": (0xC000003E, 41), "aarch64": (0xC00000B7, 198)}
AF_NETLINK = 16
PR_SET_SECCOMP, PR_SET_NO_NEW_PRIVS, SECCOMP_MODE_FILTER = 22, 38, 2

LOAD, JUMP_IF_EQUAL, RETURN = 0x20, 0x15, 0x06  # BPF_LD|W|ABS, BPF_JMP|JEQ|K, BPF_RET|K
ALLOW, FAIL = 0x7FFF0000, 0x00050000 | errno.EAFNOSUPPORT


class Program(ctypes.Structure):
    _fields_ = [("len", ctypes.c_ushort), ("filter", ctypes.c_char_p)]


def block_netlink() -> None:
    audit_arch, sys_socket = ARCH[platform.machine()]
    code = b"".join(
        struct.pack("HBBI", *instruction)
        for instruction in [
            (LOAD, 0, 0, 4),  # seccomp_data.arch
            (JUMP_IF_EQUAL, 0, 5, audit_arch),
            (LOAD, 0, 0, 0),  # seccomp_data.nr
            (JUMP_IF_EQUAL, 0, 3, sys_socket),
            (LOAD, 0, 0, 16),  # seccomp_data.args[0], the address family
            (JUMP_IF_EQUAL, 0, 1, AF_NETLINK),
            (RETURN, 0, 0, FAIL),
            (RETURN, 0, 0, ALLOW),
        ]
    )
    libc = ctypes.CDLL(None, use_errno=True)
    program = Program(len(code) // 8, code)
    if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) or libc.prctl(
        PR_SET_SECCOMP, SECCOMP_MODE_FILTER, ctypes.byref(program), 0, 0
    ):
        raise OSError(ctypes.get_errno(), "seccomp filter refused")


if len(sys.argv) < 2:
    sys.exit("usage: without-netlink.py <command> [args…]")
try:
    if sys.platform == "linux":
        block_netlink()
except (KeyError, OSError) as e:
    print(f"! netlink not blocked ({e!r}): container changes can fail page loads", file=sys.stderr)
os.execvp(sys.argv[1], sys.argv[1:])
