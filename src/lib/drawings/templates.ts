import type { DrawingType } from '#lib/types/drawings.ts';
import type { DrawingStyleByType, DrawingTemplate } from '#lib/types/drawingTemplates.ts';

/** Named SQLite snapshots, separate from Drawing persistence and Electron-managed defaults. */
export interface DrawingTemplateCollection {
	list<T extends DrawingType>(type: T): Promise<DrawingTemplate<T>[]>;
	create<T extends DrawingType>(
		type: T,
		name: string,
		style: DrawingStyleByType[T]
	): Promise<DrawingTemplate<T>>;
	rename<T extends DrawingType>(
		template: DrawingTemplate<T>,
		name: string
	): Promise<DrawingTemplate<T>>;
	overwrite<T extends DrawingType>(
		target: DrawingTemplate<T>,
		style: DrawingStyleByType[T]
	): Promise<DrawingTemplate<T>>;
	delete(target: Pick<DrawingTemplate, 'id' | 'revision'>): Promise<void>;
}
