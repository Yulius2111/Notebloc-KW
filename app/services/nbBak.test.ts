import { expect, test } from 'vitest';
import { NbDocumentRow, NbPageRow, buildNbImportPlan } from './nbBak';

const doc = (o: Partial<NbDocumentRow>): NbDocumentRow => ({ i_document_id: 1, c_document_title: 'd', i_date_create: 10, i_date_modify: 20, i_is_directory: 0, i_directory_id: 0, i_date_trash: null, ...o });
const page = (o: Partial<NbPageRow>): NbPageRow => ({
    i_page_id: 1,
    c_storage_path: 'p1',
    i_date_create: 11,
    i_date_modify: 21,
    i_page_index: 1,
    i_document_id: 1,
    i_result_file_size: 5,
    i_result_image_width: 100,
    i_result_image_height: 200,
    c_title: null,
    i_date_trash: null,
    i_status: 0,
    ...o
});
const all = () => true;

test('maps a document with ordered pages and whole-image sizes', () => {
    const plan = buildNbImportPlan([doc({ c_document_title: ' Recipe ' })], [page({ i_page_id: 2, c_storage_path: 'b', i_page_index: 2 }), page({ i_page_id: 1, c_storage_path: 'a', i_page_index: 1, c_title: 'cover' })], all);
    expect(plan.documents).toHaveLength(1);
    expect(plan.documents[0].name).toBe('Recipe');
    expect(plan.documents[0].id).toBe('nbbak-1');
    expect(plan.documents[0].pages.map((p) => p.id)).toEqual(['nbbak-1', 'nbbak-2']);
    expect(plan.documents[0].pages[0]).toMatchObject({ name: 'cover', imageRelPath: 'a/result.jpg', width: 100, height: 200 });
});

test('nested directories become "a/b" folder names and keep their ancestors', () => {
    const plan = buildNbImportPlan([doc({ i_document_id: 10, c_document_title: 'Kitchen', i_is_directory: 1 }), doc({ i_document_id: 11, c_document_title: 'Cold/Prep', i_is_directory: 1, i_directory_id: 10 }), doc({ i_document_id: 12, i_directory_id: 11 })], [page({ i_document_id: 12 })], all);
    expect(plan.folders.map((f) => f.name)).toEqual(['Kitchen', 'Kitchen/Cold-Prep']);
    expect(plan.documents[0].nbFolderId).toBe(11);
});

test('trashed documents/pages and pages without an image file are skipped', () => {
    const docs = [doc({ i_document_id: 1 }), doc({ i_document_id: 2, i_date_trash: 5 })];
    const pages = [page({ i_page_id: 1, i_document_id: 1 }), page({ i_page_id: 2, i_document_id: 1, c_storage_path: 'missing', i_page_index: 2 }), page({ i_page_id: 3, i_document_id: 1, i_status: 1, i_date_trash: 9, c_storage_path: 'gone' }), page({ i_page_id: 4, i_document_id: 2 })];
    const plan = buildNbImportPlan(docs, pages, (rel) => rel !== 'missing/result.jpg');
    expect(plan.documents.map((d) => d.id)).toEqual(['nbbak-1']);
    expect(plan.documents[0].pages).toHaveLength(1);
    expect(plan.skippedPages).toBe(1);
    expect(plan.skippedTrashed).toBe(2);
});

test('includeTrashed brings trashed documents and pages back', () => {
    const plan = buildNbImportPlan([doc({ i_date_trash: 5 })], [page({ i_status: 1, i_date_trash: 5 })], all, true);
    expect(plan.documents).toHaveLength(1);
    expect(plan.documents[0].pages).toHaveLength(1);
});

test('a document without any importable page is not created, and a directory cycle does not hang', () => {
    const plan = buildNbImportPlan([doc({ i_document_id: 1 }), doc({ i_document_id: 20, i_is_directory: 1, i_directory_id: 21, c_document_title: 'A' }), doc({ i_document_id: 21, i_is_directory: 1, i_directory_id: 20, c_document_title: 'B' }), doc({ i_document_id: 3, i_directory_id: 20 })], [page({ i_document_id: 3 })], all);
    expect(plan.documents.map((d) => d.id)).toEqual(['nbbak-3']);
    expect(plan.folders.length).toBeGreaterThan(0);
});
