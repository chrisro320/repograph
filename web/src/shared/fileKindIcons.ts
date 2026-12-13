import { File, FileAudio, FileCode, FileImage, FileText, FileVideo, Package } from 'lucide-react';
import type { FileKind } from '@contract';

export const iconForKind = {
  image: FileImage, video: FileVideo, audio: FileAudio, model: Package,
  doc: FileText, code: FileCode, data: FileCode, other: File,
} satisfies Record<FileKind, typeof File>;
