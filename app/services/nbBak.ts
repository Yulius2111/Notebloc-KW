/**
 * Pure mapping of a `.nb-bak` backup (a plain tar: app_data/app.db + one folder per page) to this app's model.
 * No NativeScript import here on purpose: it is unit tested in node with the real backup layout.
 *
 * Backup layout:
 *   app_data/app.db                       SQLite: tables `document` (folders AND documents) and `page`
 *   app_data/<c_storage_path>/result.jpg  processed page image (the original is NOT part of the backup)
 *   app_data/<c_storage_path>/thumbnail.jpg, process.info, etag.json   (ignored)
 */

export interface NbDocumentRow {
    i_document_id: number;
    c_document_title: string | null;
    i_date_create: number | null;
    i_date_modify: number | null;
    i_is_directory: number | null;
    i_directory_id: number | null;
    i_date_trash: number | null;
}

export interface NbPageRow {
    i_page_id: number;
    c_storage_path: string | null;
    i_date_create: number | null;
    i_date_modify: number | null;
    i_page_index: number | null;
    i_document_id: number;
    i_result_file_size: number | null;
    i_result_image_width: number | null;
    i_result_image_height: number | null;
    c_title: string | null;
    i_date_trash: number | null;
    i_status: number | null;
}

export interface NbFolderPlan {
    nbId: number;
    /** full path name, subfolders joined with "/" (this app's folder naming) */
    name: string;
    modifiedDate: number;
}

export interface NbPagePlan {
    id: string;
    name?: string;
    createdDate: number;
    modifiedDate: number;
    /** path relative to the extracted `app_data` folder */
    imageRelPath: string;
    width: number;
    height: number;
}

export interface NbDocumentPlan {
    id: string;
    name?: string;
    createdDate: number;
    modifiedDate: number;
    /** nb id of the parent directory, undefined for the root */
    nbFolderId?: number;
    pages: NbPagePlan[];
}

export interface NbImportPlan {
    folders: NbFolderPlan[];
    documents: NbDocumentPlan[];
    skippedPages: number;
    skippedTrashed: number;
}

export const NB_DOC_ID_PREFIX = 'nbbak-';
export const NB_PAGE_IMAGE = 'result.jpg';

const isTrashed = (v: number | null | undefined) => !!v && v > 0;
const cleanSegment = (s: string) => s.replace(/\//g, '-').trim();

/**
 * @param hasFile tells whether a path relative to `app_data` exists in the extracted backup
 * @param includeTrashed import documents/pages that were in the trash of the source app (off by default)
 */
export function buildNbImportPlan(documents: NbDocumentRow[], pages: NbPageRow[], hasFile: (relPath: string) => boolean, includeTrashed = false): NbImportPlan {
    let skippedPages = 0;
    let skippedTrashed = 0;

    const dirs = new Map<number, NbDocumentRow>();
    documents.forEach((d) => {
        if (d.i_is_directory === 1 && (includeTrashed || !isTrashed(d.i_date_trash))) {
            dirs.set(d.i_document_id, d);
        }
    });

    // directory path = chain of titles up to the root; guards against cycles and missing parents
    const nameCache = new Map<number, string | null>();
    const dirName = (id: number, seen = new Set<number>()): string | null => {
        if (nameCache.has(id)) return nameCache.get(id);
        const dir = dirs.get(id);
        if (!dir || seen.has(id)) return null;
        seen.add(id);
        const own = cleanSegment(dir.c_document_title || '') || 'folder';
        let result = own;
        if (dir.i_directory_id && dirs.has(dir.i_directory_id)) {
            const parent = dirName(dir.i_directory_id, seen);
            if (parent) result = parent + '/' + own;
        }
        nameCache.set(id, result);
        return result;
    };

    const pagesByDoc = new Map<number, NbPageRow[]>();
    pages.forEach((p) => {
        const list = pagesByDoc.get(p.i_document_id) || [];
        list.push(p);
        pagesByDoc.set(p.i_document_id, list);
    });

    const docPlans: NbDocumentPlan[] = [];
    const usedFolders = new Set<number>();
    documents.forEach((d) => {
        if (d.i_is_directory === 1) return;
        if (!includeTrashed && isTrashed(d.i_date_trash)) {
            skippedTrashed++;
            return;
        }
        const pagePlans: NbPagePlan[] = [];
        (pagesByDoc.get(d.i_document_id) || [])
            .slice()
            .sort((a, b) => (a.i_page_index ?? 0) - (b.i_page_index ?? 0))
            .forEach((p) => {
                if (!includeTrashed && ((p.i_status ?? 0) !== 0 || isTrashed(p.i_date_trash))) {
                    skippedTrashed++;
                    return;
                }
                const rel = p.c_storage_path ? `${p.c_storage_path}/${NB_PAGE_IMAGE}` : null;
                if (!rel || !hasFile(rel)) {
                    skippedPages++; // image is not in the backup (e.g. a partial backup)
                    return;
                }
                const created = p.i_date_create || d.i_date_create || Date.now();
                pagePlans.push({
                    id: NB_DOC_ID_PREFIX + p.i_page_id,
                    name: p.c_title?.trim() || undefined,
                    createdDate: created,
                    modifiedDate: p.i_date_modify || created,
                    imageRelPath: rel,
                    width: p.i_result_image_width || 0,
                    height: p.i_result_image_height || 0
                });
            });
        if (!pagePlans.length) return; // nothing to show: do not create empty documents
        const parent = d.i_directory_id && dirs.has(d.i_directory_id) ? d.i_directory_id : undefined;
        if (parent !== undefined) usedFolders.add(parent);
        const created = d.i_date_create || Date.now();
        docPlans.push({
            id: NB_DOC_ID_PREFIX + d.i_document_id,
            name: d.c_document_title?.trim() || undefined,
            createdDate: created,
            modifiedDate: d.i_date_modify || created,
            nbFolderId: parent,
            pages: pagePlans
        });
    });

    // keep only the folders that hold something, plus their ancestors
    const keep = new Set<number>();
    usedFolders.forEach((id) => {
        let cur: number | undefined = id;
        const guard = new Set<number>();
        while (cur && dirs.has(cur) && !guard.has(cur)) {
            guard.add(cur);
            keep.add(cur);
            const next = dirs.get(cur).i_directory_id;
            cur = next && dirs.has(next) ? next : undefined;
        }
    });
    const folders: NbFolderPlan[] = [];
    keep.forEach((id) => {
        const name = dirName(id);
        if (name) folders.push({ nbId: id, name, modifiedDate: dirs.get(id).i_date_modify || Date.now() });
    });
    folders.sort((a, b) => a.name.localeCompare(b.name));

    return { folders, documents: docPlans, skippedPages, skippedTrashed };
}
