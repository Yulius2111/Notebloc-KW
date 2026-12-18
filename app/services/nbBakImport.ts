import { File, Folder, knownFolders, path } from '@nativescript/core';
import { openOrCreate } from '@nativescript-community/sqlite';
import { untar } from 'plugin-zip';
import { EVENT_DOCUMENT_ADDED } from '~/utils/constants';
import type { Document } from '~/models/OCRDocument';
import type { DocumentsService } from './documents';
import { NbDocumentRow, NbPageRow, buildNbImportPlan } from './nbBak';

export interface NbImportResult {
    folders: number;
    documents: number;
    pages: number;
    /** documents already in the app (same backup imported twice) */
    alreadyPresent: number;
    skippedPages: number;
    skippedTrashed: number;
}

export function isNbBakPath(filePath: string) {
    return /\.(nb-bak|nbbak)$/i.test(filePath || '');
}

/** the backup is a plain tar: app_data/app.db + app_data/<page folder>/result.jpg */
export async function importNbBak(documentsService: DocumentsService, archivePath: string, options: { includeTrashed?: boolean; onProgress?: (text: string) => void } = {}): Promise<NbImportResult> {
    const tempDir = knownFolders.temp().getFolder(`nbbak_${Date.now()}`, true);
    try {
        options.onProgress?.('extract');
        await untar({ archive: archivePath, directory: tempDir.path });

        const appData = findAppData(tempDir);
        const dbPath = path.join(appData, 'app.db');
        if (!File.exists(dbPath)) {
            throw new Error('not a valid .nb-bak backup: app.db is missing');
        }

        const db = openOrCreate(dbPath);
        let documents: NbDocumentRow[];
        let pages: NbPageRow[];
        try {
            documents = (await db.select('SELECT * FROM document', [])) as NbDocumentRow[];
            pages = (await db.select('SELECT * FROM page', [])) as NbPageRow[];
        } finally {
            await db.close();
        }

        const plan = buildNbImportPlan(documents, pages, (rel) => File.exists(path.join(appData, rel)), options.includeTrashed);
        const result: NbImportResult = { folders: 0, documents: 0, pages: 0, alreadyPresent: 0, skippedPages: plan.skippedPages, skippedTrashed: plan.skippedTrashed };

        // folders: reuse a folder with the same name, create the others (and their ancestors)
        const nbToFolderId = new Map<number, number>();
        if (plan.folders.length) {
            await documentsService.folderRepository.ensureAncestors(plan.folders.map((f) => f.name));
            let existing = await documentsService.folderRepository.search();
            const byName = new Map(existing.map((f) => [f.name, f.id]));
            const usedIds = new Set(existing.map((f) => f.id));
            for (const folder of plan.folders) {
                let id = byName.get(folder.name);
                if (id === undefined) {
                    id = usedIds.has(folder.nbId) ? Date.now() : folder.nbId;
                    while (usedIds.has(id)) id++;
                    await documentsService.folderRepository.create({ id, name: folder.name, modifiedDate: folder.modifiedDate });
                    usedIds.add(id);
                    byName.set(folder.name, id);
                    result.folders++;
                }
                nbToFolderId.set(folder.nbId, id);
            }
        }

        for (let index = 0; index < plan.documents.length; index++) {
            const planned = plan.documents[index];
            options.onProgress?.(`${index + 1}/${plan.documents.length}`);
            if (await documentsService.documentRepository.existsById(planned.id)) {
                result.alreadyPresent++;
                continue;
            }
            const folderId = planned.nbFolderId !== undefined ? nbToFolderId.get(planned.nbFolderId) : undefined;
            const doc = await documentsService.documentRepository.createDocument({
                id: planned.id,
                name: planned.name,
                createdDate: planned.createdDate,
                modifiedDate: planned.modifiedDate,
                folders: folderId !== undefined ? [folderId] : [],
                pagesOrder: planned.pages.map((p) => p.id),
                _synced: 0
            } as Document);

            // the original photo is not part of a .nb-bak: the processed image is the page, the crop is the whole image
            await doc.addPages(
                planned.pages.map((p) => ({
                    id: p.id,
                    name: p.name,
                    createdDate: p.createdDate,
                    modifiedDate: p.modifiedDate,
                    imagePath: path.join(appData, p.imageRelPath),
                    width: p.width,
                    height: p.height,
                    rotation: 0,
                    scale: 1,
                    crop: [
                        [0, 0],
                        [p.width, 0],
                        [p.width, p.height],
                        [0, p.height]
                    ],
                    sourceImageWidth: p.width,
                    sourceImageHeight: p.height,
                    sourceImageRotation: 0
                })) as any,
                true,
                true
            );
            const folder = folderId !== undefined ? await documentsService.folderRepository.get(folderId) : undefined;
            documentsService.notify({ eventName: EVENT_DOCUMENT_ADDED, doc, folder });
            result.documents++;
            result.pages += planned.pages.length;
        }
        return result;
    } finally {
        if (Folder.exists(tempDir.path)) {
            await tempDir.remove();
        }
    }
}

function findAppData(root: Folder) {
    const direct = path.join(root.path, 'app_data');
    if (Folder.exists(direct)) {
        return direct;
    }
    // be tolerant to a differently named top folder
    const entities = root.getEntitiesSync();
    for (const entity of entities) {
        if (entity instanceof Folder && File.exists(path.join(entity.path, 'app.db'))) {
            return entity.path;
        }
    }
    return root.path;
}
