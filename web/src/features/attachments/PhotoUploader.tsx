export interface PhotoUploaderProps {
  onChange: (files: File[]) => void;
}

/** Slot for Dev 2. Collects and previews files only. Renders nothing until filled. */
export function PhotoUploader(_props: PhotoUploaderProps) {
  return null;
}

export default PhotoUploader;
