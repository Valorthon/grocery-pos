// Admin-only folders for restores and export verification (#366).
//
// A fresh restore copies the store's secrets into a data root that may not
// exist yet, and an export check runs a scratch copy of the whole store
// beside it. Both folders, and the parent they are created in, must be
// controlled by SYSTEM/Administrators only, and must not be reparse points
// (junctions, symlinks) that redirect the writes elsewhere. Windows facts
// come from an injectable `exec` so the decisions are tested on Linux.
//
// The parent (ProgramData\Valorthon) is different from what is in it: only
// SYSTEM/Administrators may change it, but Users may read it, as Windows lets
// them read ProgramData. A LAN terminal keeps its shortcut icons and help in
// GroceryPOS-Terminal there, which inherits this, and the services' accounts
// look their own folders up through it. GroceryPOS, GroceryPOS-Handover and
// GroceryPOS-Verify don't inherit, so nothing of theirs becomes readable.
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { RefusedError } from '../runtime/provision.mjs';

/** Well-known SIDs: SYSTEM and BUILTIN\Administrators. */
export const ADMIN_SIDS = Object.freeze(['S-1-5-18', 'S-1-5-32-544']);

/** Owner Administrators, inheritance removed, SYSTEM + Administrators only. */
export function secureFolderSteps(path) {
    return [
        ['icacls', [path, '/setowner', '*S-1-5-32-544']],
        [
            'icacls',
            [
                path,
                '/inheritance:r',
                '/grant:r',
                '*S-1-5-18:(OI)(CI)F',
                '*S-1-5-32-544:(OI)(CI)F',
            ],
        ],
    ];
}

function powershell(command) {
    return [
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', command],
    ];
}

const quoted = (path) => `'${path.replace(/'/g, "''")}'`;

/** The parent's whole access list: not inherited, SYSTEM and Administrators
 *  full control, Users read, all passed on to what is created in it. */
export const PARENT_DACL =
    'D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)';

/**
 * Replaces the parent's access list in one step, so no older grant stays
 * (icacls keeps explicit ones). Never the owner: that would launder a folder
 * somebody else prepared. Windows passes the change on to children that
 * inherit; protected ones keep their own list.
 */
export function parentAclStep(path) {
    return powershell(
        `$ErrorActionPreference = 'Stop'; $d = New-Object System.Security.AccessControl.DirectorySecurity; ` +
            `$d.SetSecurityDescriptorSddlForm('${PARENT_DACL}', 'Access'); ` +
            `[System.IO.Directory]::SetAccessControl(${quoted(path)}, $d)`,
    );
}

/** PowerShell that prints each child's name, owner SID and whether it is a
 *  reparse point. An unreadable owner is null, never a missing child. */
export function childrenQuery(path) {
    return powershell(
        `$ErrorActionPreference = 'Stop'; $s = [System.Security.Principal.SecurityIdentifier]; ` +
            `$c = @(Get-ChildItem -LiteralPath ${quoted(path)} -Force | ForEach-Object { $o = $null; ` +
            `try { $o = (Get-Acl -LiteralPath $_.FullName).GetOwner($s).Value } catch { }; ` +
            `[pscustomobject]@{ Name = $_.Name; Link = (([int]$_.Attributes -band 1024) -ne 0); Owner = $o } }); ` +
            `[pscustomobject]@{ Children = $c } | ConvertTo-Json -Depth 4 -Compress`,
    );
}

/** PowerShell that prints a folder's owner SID and every ACE's SID. */
export function aclQuery(path) {
    const literal = path.replace(/'/g, "''");
    return [
        'powershell.exe',
        [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `$a = Get-Acl -LiteralPath '${literal}'; $s = [System.Security.Principal.SecurityIdentifier]; ` +
                `$rules = @($a.GetAccessRules($true, $true, $s)); ` +
                `[pscustomobject]@{ Owner = $a.GetOwner($s).Value; Sids = @($rules | ForEach-Object { $_.IdentityReference.Value }); Rules = @($rules | ForEach-Object { [pscustomobject]@{ Sid = $_.IdentityReference.Value; Rights = [int]$_.FileSystemRights; Allow = ($_.AccessControlType -eq 'Allow'); InheritOnly = (($_.PropagationFlags -band 2) -ne 0) } }) } | ConvertTo-Json -Depth 4 -Compress`,
        ],
    ];
}

/** Problems with a folder's ACL facts (`{Owner, Sids}`), else []. */
export function aclProblems(facts, { checkAces = true } = {}) {
    const problems = [];
    if (!ADMIN_SIDS.includes(facts?.Owner))
        problems.push(`owned by ${facts?.Owner ?? 'unknown'}`);
    if (checkAces)
        for (const sid of [].concat(facts?.Sids ?? []))
            if (!ADMIN_SIDS.includes(sid)) problems.push(`grants ${sid}`);
    return problems;
}

export const realExec = (file, args) =>
    execFileSync(file, args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
    });

function context(ctx = {}) {
    return {
        platform: ctx.platform ?? process.platform,
        exec: ctx.exec ?? realExec,
        lstat: ctx.lstat ?? lstat,
        mkdir: ctx.mkdir ?? mkdir,
    };
}

async function existing(c, path) {
    try {
        return await c.lstat(path);
    } catch (error) {
        if (error.code === 'ENOENT') return undefined;
        throw error;
    }
}

function facts(c, path) {
    return JSON.parse(c.exec(...aclQuery(path)));
}

/** Refuses a junction/symlink (Node reports Windows junctions as links). */
export async function assertPlainFolder(path, ctx) {
    const c = context(ctx);
    const info = await c.lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory())
        throw new RefusedError(
            `${path} is a link or junction, not a plain folder. Restart the PC, delete it as an administrator, and try again.`,
        );
}

// Create or delete children, change attributes, permissions or the owner.
const MUTATION_RIGHTS = 0x500d0156;

const ACCOUNTS = {
    'S-1-1-0': 'Everyone',
    'S-1-5-11': 'Authenticated Users',
    'S-1-5-32-545': 'Users',
};
const account = (sid) => (ACCOUNTS[sid] ? `${ACCOUNTS[sid]} (${sid})` : sid);

/** SIDs other than SYSTEM/Administrators that can change the parent. */
function parentMutators(info) {
    const sids = new Set();
    // Read-only access is harmless here and may be inherited from ProgramData.
    // Creating/deleting children, changing permissions or taking ownership is not.
    // Inherit-only mutation grants are unsafe too: newly created children inherit
    // them before restriction. Only CREATOR OWNER is safe for our admin creator.
    if (Array.isArray(info?.Rules)) {
        for (const rule of info.Rules)
            if (
                !ADMIN_SIDS.includes(rule.Sid) &&
                rule.Allow &&
                !(rule.Sid === 'S-1-3-0' && rule.InheritOnly) &&
                (rule.Rights & MUTATION_RIGHTS) !== 0
            )
                sids.add(rule.Sid);
    } else {
        // Fail closed when an older/incomplete facts provider omits rights.
        for (const sid of [].concat(info?.Sids ?? []))
            if (!ADMIN_SIDS.includes(sid)) sids.add(sid);
    }
    return [...sids];
}

const WHAT_TO_DO =
    'As an administrator, look at what it holds: delete it if nothing in it is worth keeping, else ask your vendor. Then try again.';

/**
 * The problem with an existing folder's owner, else undefined. Only SYSTEM
 * and Administrators pass: what Windows gives an elevated administrator's
 * folders. A person's own SID is refused even if they are an administrator,
 * as their programs that are not elevated control what that SID owns.
 * TrustedInstaller never makes these folders.
 */
function ownerProblem(path, info) {
    return ADMIN_SIDS.includes(info?.Owner)
        ? undefined
        : `${path} already exists and is owned by ${account(info?.Owner ?? 'unknown')}, not by the administrators, so a standard user may have prepared it.`;
}

/**
 * Children somebody other than an administrator put there while the parent
 * was open to them: their owner keeps control of them whatever the parent
 * allows afterwards, and a link redirects what is written through it.
 */
function plantedChildren(c, parent) {
    const { Children } = JSON.parse(c.exec(...childrenQuery(parent)));
    const problems = [];
    for (const child of [].concat(Children ?? [])) {
        const path = join(parent, child.Name);
        if (child.Link)
            problems.push(`${path} is a link or junction, not a plain folder.`);
        else problems.push(ownerProblem(path, child));
    }
    return problems.filter(Boolean);
}

/** The problem with the parent's owner or access list, else undefined. */
function parentProblem(parent, info) {
    const owner = ownerProblem(parent, info);
    if (owner) return owner;
    const mutators = parentMutators(info);
    return mutators.length
        ? `${parent} can be changed by ${mutators.map(account).join(', ')}, not only by administrators.`
        : undefined;
}

function refuse(...problems) {
    const found = problems.filter(Boolean);
    if (found.length)
        throw new RefusedError(`${found.join(' ')} ${WHAT_TO_DO}`);
}

/**
 * The parent the folder is created in (for example C:\ProgramData\Valorthon):
 * created here and secured, or an existing plain folder owned by
 * SYSTEM/Administrators, which is tightened when others can change it (every
 * installation before this made it with ProgramData's rights). A standard
 * user could otherwise replace the folder below it between our checks.
 *
 * While it was open to them they may also have prepared something in it, so
 * every child is checked before anything is changed, and again afterwards,
 * when nobody else can add one any more.
 */
export async function secureParent(parent, ctx) {
    const c = context(ctx);
    let created = false;
    try {
        // Never recursively accept a folder or junction a racing user made.
        await c.mkdir(parent, { mode: 0o755 });
        created = true;
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
    }
    await assertPlainFolder(parent, c);
    if (c.platform !== 'win32') return;
    if (created) {
        c.exec(...secureFolderSteps(parent)[0]);
    } else {
        const info = facts(c, parent);
        refuse(ownerProblem(parent, info));
        refuse(...plantedChildren(c, parent));
        if (!parentMutators(info).length) return;
    }
    c.exec(...parentAclStep(parent));
    await assertPlainFolder(parent, c);
    refuse(parentProblem(parent, facts(c, parent)));
    refuse(...plantedChildren(c, parent));
}

/**
 * The installer's version (install, repair and so upgrade): creates the
 * parent secured or tightens an existing one under the same conditions, but
 * never fails the run. Returns what it left alone, as warnings.
 */
export async function secureParentOrWarn(parent, ctx) {
    const c = context(ctx);
    if (c.platform !== 'win32') return [];
    const warnings = [];
    try {
        let created = false;
        try {
            await c.mkdir(parent, { mode: 0o755 });
            created = true;
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
        }
        const info = await c.lstat(parent);
        const before = created ? undefined : facts(c, parent);
        if (info.isSymbolicLink() || !info.isDirectory())
            warnings.push(
                `${parent} is a link or junction, not a plain folder.`,
            );
        else if (before && ownerProblem(parent, before))
            warnings.push(ownerProblem(parent, before));
        else {
            if (created) c.exec(...secureFolderSteps(parent)[0]);
            if (created || parentMutators(before).length) {
                c.exec(...parentAclStep(parent));
                const after = parentProblem(parent, facts(c, parent));
                if (after) warnings.push(after);
            }
            // Tightening is right whatever is in there; the rest is named.
            warnings.push(...plantedChildren(c, parent));
        }
    } catch (error) {
        warnings.push(
            `${parent} could not be secured (${error.code ?? error.name}).`,
        );
    }
    // Never "delete it": it may hold this installation's own data.
    return warnings.map(
        (w) =>
            `${w} It was left as it is and Grocery POS keeps working. Delete nothing; ask your vendor to look at it.`,
    );
}

/**
 * Creates `path` (non-recursively, after securing its parent) or takes an
 * existing admin-owned plain folder, then makes it admin-only and checks
 * that nothing but SYSTEM/Administrators remains. `mustBeNew` refuses any
 * existing folder. `nested`: the parent is itself a folder secured this way,
 * only checked here, never given the vendor folder's access list.
 */
export async function secureFolder(
    path,
    ctx,
    { mustBeNew = false, nested = false } = {},
) {
    const c = context(ctx);
    const parent = dirname(path);
    if (nested) {
        await assertPlainFolder(parent, c);
        if (c.platform === 'win32')
            refuse(parentProblem(parent, facts(c, parent)));
    } else {
        await secureParent(parent, c);
    }
    const found = await existing(c, path);
    if (found) {
        if (mustBeNew) throw new RefusedError(`${path} already exists.`);
        await assertPlainFolder(path, c);
        if (c.platform === 'win32') refuse(ownerProblem(path, facts(c, path)));
    } else {
        await mkdir(path, { mode: 0o700 });
    }
    if (c.platform === 'win32') {
        for (const step of secureFolderSteps(path)) c.exec(...step);
    } else {
        await chmod(path, 0o700);
    }
}

/** An installation's data root: a plain folder an administrator made. */
export async function assertAdminOwned(path, ctx) {
    const c = context(ctx);
    await assertPlainFolder(path, c);
    if (c.platform !== 'win32') return;
    const problem = ownerProblem(path, facts(c, path));
    if (problem)
        throw new RefusedError(`${problem} Delete nothing; ask your vendor.`);
}

/** After securing: a plain folder and, on Windows, admin-only ACEs. */
export async function assertAdminOnly(path, ctx) {
    const c = context(ctx);
    await assertPlainFolder(path, c);
    if (c.platform !== 'win32') return;
    const problems = aclProblems(facts(c, path));
    if (problems.length)
        throw new RefusedError(
            `${path} is not admin-only (${problems.join(', ')}); no secret was copied.`,
        );
}

/** The folder holds exactly `names` (what this run created), nothing else. */
export async function assertOnly(path, names) {
    const extra = (await readdir(path)).filter((n) => !names.includes(n));
    if (extra.length)
        throw new RefusedError(
            `${path} gained unexpected entries (${extra.join(', ')}); no secret was copied.`,
        );
}
