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
import { basename, dirname, join } from 'node:path';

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

// PowerShell also ends a quoted string at the typographic single quotes.
const quoted = (path) =>
    `'${path.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;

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

/** PowerShell that prints each child's name (Base64 of UTF-8: the console's
 *  code page could turn a character of it into one that breaks the JSON),
 *  owner SID and whether it is a reparse point. An unreadable owner is null,
 *  never a missing child. */
export function childrenQuery(path) {
    return powershell(
        `$ErrorActionPreference = 'Stop'; $s = [System.Security.Principal.SecurityIdentifier]; ` +
            `$c = @(Get-ChildItem -LiteralPath ${quoted(path)} -Force | ForEach-Object { $o = $null; ` +
            `try { $o = (Get-Acl -LiteralPath $_.FullName).GetOwner($s).Value } catch { }; ` +
            `[pscustomobject]@{ Name = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($_.Name)); Link = (([int]$_.Attributes -band 1024) -ne 0); Owner = $o } }); ` +
            `[pscustomobject]@{ Children = $c } | ConvertTo-Json -Depth 4 -Compress`,
    );
}

/** PowerShell that prints a folder's owner SID and every ACE's SID. */
export function aclQuery(path) {
    return [
        'powershell.exe',
        [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `$a = Get-Acl -LiteralPath ${quoted(path)}; $s = [System.Security.Principal.SecurityIdentifier]; ` +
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

/** Windows' answer, parsed; a refusal when it fails or takes too long. */
function probe(c, path, query, valid) {
    let reason = 'unexpected answer';
    try {
        const answer = JSON.parse(c.exec(...query));
        if (valid(answer)) return answer;
    } catch (error) {
        // Never the message: it quotes the whole command.
        reason = error.code ?? error.name;
    }
    throw new RefusedError(
        `The permissions of ${path} could not be read (${reason}). ${TRY_AGAIN}`,
    );
}

function change(c, path, step) {
    try {
        c.exec(...step);
    } catch (error) {
        throw new RefusedError(
            `The permissions of ${path} could not be changed (${error.code ?? error.name}). ${TRY_AGAIN}`,
        );
    }
}

const TRY_AGAIN =
    'Restart the PC and run the same command again as an administrator. If it happens again, delete nothing and ask your vendor.';

const facts = (c, path) =>
    probe(c, path, aclQuery(path), (a) => typeof a?.Owner === 'string');

const isPlain = (info) => !info.isSymbolicLink() && info.isDirectory();

/** Refuses a junction/symlink (Node reports Windows junctions as links). */
export async function assertPlainFolder(
    path,
    ctx,
    advice = 'Restart the PC, delete it as an administrator, and try again.',
) {
    const c = context(ctx);
    if (!isPlain(await c.lstat(path)))
        throw new RefusedError(
            `${path} is a link or junction, not a plain folder. ${advice}`,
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

/** For what may hold the store's data or was found by the installer. */
const VENDOR = 'Delete nothing; ask your vendor.';

/**
 * Our own folder (ProgramData\Valorthon, or its like in a test): the only
 * existing parent whose access list may be replaced. With another data root
 * the parent can be anything, even a whole drive that others work in.
 */
const isVendorFolder = (path) =>
    dirname(path) !== path && basename(path).toLowerCase() === 'valorthon';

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
    const { Children } = probe(c, parent, childrenQuery(parent), (a) =>
        Array.isArray(a?.Children),
    );
    const problems = [];
    for (const child of Children) {
        const path = join(
            parent,
            Buffer.from(String(child.Name), 'base64').toString('utf8'),
        );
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

function refuse(problems, advice = WHAT_TO_DO) {
    const found = [].concat(problems).filter(Boolean);
    if (found.length) throw new RefusedError(`${found.join(' ')} ${advice}`);
}

/** A plain folder that only administrators own and can change. */
async function assertParent(c, parent, advice) {
    await assertPlainFolder(parent, c, advice);
    if (c.platform === 'win32')
        refuse(parentProblem(parent, facts(c, parent)), advice);
}

/** Creates a folder, never recursively: false when something is there. */
async function make(c, path) {
    try {
        await c.mkdir(path, { mode: 0o755 });
        return true;
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        return false;
    }
}

/**
 * The parent the folder is created in (for example C:\ProgramData\Valorthon):
 * created here and secured, or an existing plain folder owned by
 * SYSTEM/Administrators. A standard user could otherwise replace the folder
 * below it between our checks. Our own vendor folder is tightened when others
 * can change it (every installation before this made it with ProgramData's
 * rights); any other parent they can change is refused as it is.
 *
 * While the vendor folder was open they may also have prepared something in
 * it, so its direct children are checked before anything is changed, and
 * again afterwards, when nobody else can add one any more.
 */
export async function secureParent(parent, ctx) {
    const c = context(ctx);
    const created = await make(c, parent);
    await assertPlainFolder(parent, c);
    if (c.platform !== 'win32') return;
    if (!isVendorFolder(parent)) {
        if (created)
            for (const step of secureFolderSteps(parent))
                change(c, parent, step);
        return assertParent(c, parent);
    }
    if (created) {
        change(c, parent, secureFolderSteps(parent)[0]);
    } else {
        const info = facts(c, parent);
        refuse(ownerProblem(parent, info));
        refuse(plantedChildren(c, parent));
        if (!parentMutators(info).length) return;
    }
    change(c, parent, parentAclStep(parent));
    await assertParent(c, parent);
    refuse(plantedChildren(c, parent));
}

/**
 * The installer's version (install, repair and so upgrade): creates the
 * vendor folder secured or tightens an existing one under the same
 * conditions, but never fails the run. Returns what is wrong, as warnings.
 */
export async function secureParentOrWarn(parent, ctx) {
    const c = context(ctx);
    if (c.platform !== 'win32') {
        await mkdir(parent, { recursive: true });
        return [];
    }
    const warnings = [];
    let replaced = false;
    try {
        const created = await make(c, parent);
        const plain = isPlain(await c.lstat(parent));
        const before = plain && !created ? facts(c, parent) : undefined;
        const untouched = !plain
            ? `${parent} is a link or junction, not a plain folder.`
            : before && ownerProblem(parent, before);
        if (untouched) {
            warnings.push(`${untouched} Its permissions were not changed.`);
        } else {
            if (created) change(c, parent, secureFolderSteps(parent)[0]);
            if (created || parentMutators(before).length) {
                change(c, parent, parentAclStep(parent));
                replaced = true;
                await assertPlainFolder(parent, c, '');
                const after = parentProblem(parent, facts(c, parent));
                if (after)
                    warnings.push(
                        `${after} Replacing its permissions did not close it.`,
                    );
            }
            // Tightening is right whatever is in there; the rest is named.
            warnings.push(...plantedChildren(c, parent));
        }
    } catch (error) {
        const reason =
            error instanceof RefusedError
                ? error.message.trim()
                : `(${error.code ?? error.name})`;
        warnings.push(
            replaced
                ? `The permissions of ${parent} were replaced, but not everything could be checked afterwards: ${reason}`
                : `${parent} was not secured: ${reason}`,
        );
    }
    // Never "delete it": it may hold this installation's own data.
    return warnings.map((w) => (w.endsWith(VENDOR) ? w : `${w} ${VENDOR}`));
}

/**
 * What a new installation must not be built on (#726): `paths` (the vendor
 * folder first, then what is in it) that exist and are links, have an owner
 * other than SYSTEM/Administrators or can't be read. Changes nothing. With
 * `closed` the first one must also be changeable by administrators only.
 */
export async function preparedFolders(paths, ctx, { closed = false } = {}) {
    const c = context(ctx);
    const problems = [];
    for (const [i, path] of paths.entries()) {
        let problem;
        try {
            const info = await existing(c, path);
            if (!info) continue;
            if (!isPlain(info))
                problem = `${path} is a link or junction, not a plain folder.`;
            else if (c.platform === 'win32') {
                const acl = facts(c, path);
                problem =
                    i === 0 && closed
                        ? parentProblem(path, acl)
                        : ownerProblem(path, acl);
            }
        } catch {
            problem = `${path} could not be read.`;
        }
        if (problem) problems.push(problem);
        // Whatever is below a bad parent proves nothing.
        if (problem && i === 0) break;
    }
    return problems.length
        ? `${problems.join(' ')} It may hold store data that somebody moved or copied. ${VENDOR}`
        : undefined;
}

/**
 * Creates `path` (non-recursively, after securing its parent) or takes an
 * existing admin-owned plain folder, then makes it admin-only and checks
 * that nothing but SYSTEM/Administrators remains. `mustBeNew` refuses any
 * existing folder. `nested`: the parent was secured already and is only
 * checked, never given the vendor folder's access list.
 *
 * The parent is checked again once the folder is in it. Until then it may be
 * empty, and a handle somebody opened while it was open to them could still
 * turn it into a junction; a folder with something in it can't become one.
 */
export async function secureFolder(
    path,
    ctx,
    { mustBeNew = false, nested = false, advice } = {},
) {
    const c = context(ctx);
    const parent = dirname(path);
    if (nested) await assertParent(c, parent, advice);
    else await secureParent(parent, c);
    const found = await existing(c, path);
    if (found && mustBeNew) throw new RefusedError(`${path} already exists.`);
    if (!found) await c.mkdir(path, { mode: 0o700 });
    await assertParent(c, parent, advice);
    await assertPlainFolder(path, c, advice);
    if (c.platform !== 'win32') return chmod(path, 0o700);
    refuse(found && ownerProblem(path, facts(c, path)), advice);
    for (const step of secureFolderSteps(path)) change(c, path, step);
}

/**
 * The folder the first administrator's password is written to, or read from
 * when an interrupted run left one: admin-only, as is everything in it. A
 * planted password file would let its author choose that password.
 */
export async function secureHandover(dir, ctx) {
    const c = context(ctx);
    await secureFolder(dir, c, { nested: true, advice: VENDOR });
    await assertAdminOnly(dir, c);
    if (c.platform !== 'win32') return;
    refuse(plantedChildren(c, dir), VENDOR);
    for (const name of await readdir(dir)) {
        const path = join(dir, name);
        const problems = aclProblems(facts(c, path));
        if (problems.length)
            throw new RefusedError(
                `${path} is not admin-only (${problems.join(', ')}). ${VENDOR}`,
            );
    }
}

/** An installation's data root: a plain folder an administrator made. */
export async function assertAdminOwned(path, ctx) {
    const c = context(ctx);
    await assertPlainFolder(path, c);
    if (c.platform !== 'win32') return;
    const problem = ownerProblem(path, facts(c, path));
    if (problem) throw new RefusedError(`${problem} ${VENDOR}`);
}

/** After securing: a plain folder and, on Windows, admin-only ACEs. */
export async function assertAdminOnly(path, ctx) {
    const c = context(ctx);
    await assertPlainFolder(path, c);
    if (c.platform !== 'win32') return;
    const problems = aclProblems(facts(c, path));
    if (problems.length)
        throw new RefusedError(
            `${path} is not admin-only (${problems.join(', ')}); no secret was copied. ${VENDOR}`,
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
