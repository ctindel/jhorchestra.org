# jho-drive

Where the JHO team keeps its Google Drive folders, and how to reach them from this repo.
The structured data is in `folders.json` (same directory). Read this before uploading or searching Drive for JHO files.

## Reaching Drive

- Service account JSON: `~/.config/gws-jho-chad-tindel/service-account.json`, with domain-wide delegation.
- Impersonate `chad.tindel@jhorchestra.org`. Do NOT use `chad.tindel@jho.com`; it is rejected with `invalid_grant`.
- Scope: `https://www.googleapis.com/auth/drive`.
- Mint the token with `mintAccessToken()` or `tokenProvider()` in `drive.mjs` (RS256 JWT signed with `node:crypto`, no dependencies), then call the Drive REST API directly. Always pass `supportsAllDrives=true`.
  Fallback only, if `drive.mjs` is unavailable: mint in Python with `google.oauth2.service_account`, same subject, scope and rules.
- The `gws` CLI fails with a quota-project 403 for these service accounts, so do not use it for Drive.
- Never print or write the token.
- Gmail and Forms: the Forms API scope `forms.body` is delegated; `forms.body.readonly` is not.
- Uploads keep `.docx` as `.docx`.
- Asana: workspace gid `1206293605468062` (Jackson Heights Orchestra). The PAT is read from a file path the user supplies at run time. It is never stored in the repo.

## Tree

Everything lives under `Leadership_Committee_Shared` (id `1FVC4wt7k0C8mfiWcIhG8aabEhhouv_gQ`), which sits directly in My Drive.

```
Leadership_Committee_Shared
├── YYYY-YYYY JHO Concerts              (season concert parent)
│   └── Month D YYYY Concert[ suffix]   (one per concert: posters, forms, email drafts)
├── MUSIC LIBRARY
│   └── YY-YY                           (season)
│       └── MM.DD.YYYY Concert[ suffix] (one per concert: that concert's music)
│           └── <Piece name>            (one per piece)
├── JHO Executive Cmte Meetings-AD and LC
└── Programs - PG Archive
```

## Concert folder rules

- **Per-concert folder.** Finished posters, email drafts, interest forms, and other concert files go in the concert's own folder, never in another concert's folder.
- **Season parent naming.** `YYYY-YYYY JHO Concerts`. Known parents: 2025-2026 (`1rgEejY4UpylMZh06Uj-ySW9M4mpcVKPQ`) and 2026-2027 (`1b7_vgJrHh0YXGO-YteeWQpSUpygIYeS7`).
- **Concert folder naming.** `Month D YYYY Concert`, with an unpadded day and full month name, e.g. `December 9 2026 Concert` (`1OEDBl-K9rJd4pwI7u9dRQksVLMIoqHBq`). Suffixes exist, e.g. `July 5 2026 Concert - Outdoor`. Match with the regex `^December 9 2026 Concert( .*)?$` (built from the date: `^<Month> <D> <YYYY> Concert( .*)?$`, unpadded day), not a loose prefix.
- **Music library naming.** `MUSIC LIBRARY / YY-YY / MM.DD.YYYY Concert[ suffix] / <one folder per piece>`. Example: `2026-27 / 12.09.2026 Concert / Mozart Overture to The Magic Flute` (`12dZ8zJeSqXeTtnVCVsawoEz7jZSwHlpr`).
- **Non-concert noise.** The music season folders can contain items like `05.20.2026 - LEE Drafts (For LC | Non Public)` and an `ARCHIVE` folder. These are not concerts.
- **Email drafts and interest forms** go in the concert-specific folder, same as past concerts (confirmed by the user).

## Resolve procedure (for skills)

Given a concert date `D`:

1. Compute the season: start year = `D.year` if the month is 8 or later, otherwise `D.year - 1`. The season starts in August (confirmed by the user), so July 5 2026 is in 2025-26. Rehearsals for the December concert usually start in October, but preparation (interest form, repertoire, contracts, sheet music) is well underway before then.
2. Find that season's `YYYY-YYYY JHO Concerts` parent (see the ids above, or look it up by name under `Leadership_Committee_Shared`).
3. List its children with `GET files?q='<parentId>' in parents and trashed = false&supportsAllDrives=true&includeItemsFromAllDrives=true`.
4. Keep children whose name matches `^<MonthName> <D> <YYYY> Concert( .*)?$`, with an unpadded day.
5. Exactly one match: use it. Zero matches: stop, tell the user the folder does not exist, and ask before creating it. More than one match: stop and ask.
6. Never fall back to another concert's folder, including an adjacent date or another season.
7. For the music library, repeat steps 2 to 5 under `MUSIC LIBRARY / YY-YY`, matching `^MM\.DD\.YYYY Concert( .*)?$` with a zero-padded month and day.

This matching is deterministic, so implement it in code rather than asking a model to do it.

## Caveats

- Folder ids are stable. Names and paths may change.
- Re-verify with `GET files/<id>?fields=id,name,parents&supportsAllDrives=true` before relying on a path.
