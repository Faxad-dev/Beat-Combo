import React, { useRef } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlertTriangle,
  Bookmark,
  FileText,
  GripVertical,
  ListMusic,
  Play,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import type { TrackMetadata } from '../shared/protocol.ts';

interface QueueDrawerProps {
  queue: TrackMetadata[];
  activeTrackId: string | null;
  isPlaying: boolean;
  canControl: boolean;
  canAddSongs: boolean;
  maxFileSizeMb: number;
  uploading: boolean;
  uploadError: string | null;
  savedTrackIds?: Set<string>;
  onBookmarkTrack?: (track: TrackMetadata) => void;
  onSelectTrack: (trackId: string) => void;
  onUploadTrack: (file: File, lrcFile?: File | null) => void;
  onLoadSampleBeat: () => void;
  onAttachLrc: (trackId: string, lrcFile: File) => void;
  onReorderQueue: (orderedIds: string[]) => void;
  onRemoveTrack: (trackId: string) => void;
}

function formatDuration(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return '--:--';
  const total = Math.floor(sec);
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, '0')}`;
}

interface SortableTrackRowProps {
  track: TrackMetadata;
  isActive: boolean;
  isPlaying: boolean;
  canReorder: boolean;
  canRemove: boolean;
  isBookmarked: boolean;
  onBookmark?: () => void;
  onSelect: () => void;
  onRemove: () => void;
  onAttachLrc: (file: File) => void;
}

const SortableTrackRow: React.FC<SortableTrackRowProps> = ({
  track,
  isActive,
  isPlaying,
  canReorder,
  canRemove,
  isBookmarked,
  onBookmark,
  onSelect,
  onRemove,
  onAttachLrc,
}) => {
  const lrcInputRef = useRef<HTMLInputElement | null>(null);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: track.id,
    disabled: !canReorder,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`flex items-center gap-2.5 p-2.5 border transition-colors ${
        isDragging ? 'opacity-75 bg-[#f2efeb] border-[#1a1a1a] z-20' : ''
      } ${
        isActive
          ? 'bg-[#f2efeb] border-[#1a1a1a]'
          : 'bg-white border-[#1a1a1a]/15 hover:border-[#1a1a1a]/50'
      }`}
    >
      {canReorder && (
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Reorder ${track.title}`}
          className="min-w-[32px] min-h-[44px] flex items-center justify-center text-[#1a1a1a]/40 hover:text-[#1a1a1a] touch-none cursor-grab active:cursor-grabbing"
        >
          <GripVertical className="w-4 h-4" aria-hidden="true" />
        </button>
      )}

      <button
        type="button"
        onClick={onSelect}
        disabled={!canReorder}
        className="flex-1 min-w-0 text-left flex items-center gap-3 min-h-[44px]"
      >
        <div className="w-10 h-10 border border-[#1a1a1a]/20 bg-[#f2efeb] shrink-0 overflow-hidden flex items-center justify-center">
          {track.coverDataUrl ? (
            <img
              src={track.coverDataUrl}
              alt=""
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          ) : (
            <Play
              className={`w-4 h-4 ${isActive && isPlaying ? 'text-[#d44d44]' : 'text-[#1a1a1a]/60'}`}
              aria-hidden="true"
            />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className={`text-sm font-semibold truncate ${isActive ? 'text-[#d44d44]' : 'text-[#1a1a1a]'}`}>
            {track.title}
          </div>
          <div className="text-xs text-[#1a1a1a]/60 truncate flex items-center gap-1.5">
            <span className="truncate">{track.artist}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums shrink-0">{formatDuration(track.durationSec)}</span>
            {track.iosWarning && (
              <AlertTriangle
                className="w-3.5 h-3.5 text-[#d44d44] shrink-0"
                aria-label="Format may not decode on iOS Safari"
              />
            )}
          </div>
        </div>
      </button>

      <div className="flex items-center gap-1 shrink-0">
        {onBookmark && (
          <button
            type="button"
            onClick={onBookmark}
            title={isBookmarked ? 'Saved to Cloud Track Log' : 'Save track metadata to Cloud'}
            aria-label={`Save ${track.title} to Cloud Track Log`}
            className={`min-w-[36px] min-h-[40px] flex items-center justify-center transition-colors ${
              isBookmarked
                ? 'text-[#d44d44] bg-[#d44d44]/10'
                : 'text-[#1a1a1a]/45 hover:text-[#1a1a1a] hover:bg-[#f2efeb]'
            }`}
          >
            <Bookmark className="w-4 h-4" aria-hidden="true" />
          </button>
        )}

        {canRemove && (
          <>
            <input
              ref={lrcInputRef}
              type="file"
              accept=".lrc,text/plain"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onAttachLrc(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => lrcInputRef.current?.click()}
              title={track.lrcContent ? 'Update .lrc lyrics' : 'Attach .lrc lyrics'}
              aria-label={`Attach .lrc lyrics for ${track.title}`}
              className={`min-w-[36px] min-h-[40px] flex items-center justify-center transition-colors ${
                track.lrcContent
                  ? 'text-[#d44d44] bg-[#d44d44]/10'
                  : 'text-[#1a1a1a]/45 hover:text-[#1a1a1a] hover:bg-[#f2efeb]'
              }`}
            >
              <FileText className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onRemove}
              aria-label={`Remove ${track.title} from queue`}
              className="min-w-[36px] min-h-[40px] text-[#1a1a1a]/45 hover:text-[#d44d44] hover:bg-[#d44d44]/10 flex items-center justify-center transition-colors"
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </div>
  );
};

export const QueueDrawer: React.FC<QueueDrawerProps> = ({
  queue,
  activeTrackId,
  isPlaying,
  canControl,
  canAddSongs,
  maxFileSizeMb,
  uploading,
  uploadError,
  savedTrackIds,
  onBookmarkTrack,
  onSelectTrack,
  onUploadTrack,
  onLoadSampleBeat,
  onAttachLrc,
  onReorderQueue,
  onRemoveTrack,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = queue.findIndex((t) => t.id === active.id);
    const newIdx = queue.findIndex((t) => t.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    const next = arrayMove(queue, oldIdx, newIdx);
    onReorderQueue(next.map((t) => t.id));
  };

  const handleFilesSelected = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files);
    const audioFiles = fileArr.filter((f) => !f.name.toLowerCase().endsWith('.lrc'));
    const lrcFile = fileArr.find((f) => f.name.toLowerCase().endsWith('.lrc')) || null;
    for (const audio of audioFiles) {
      onUploadTrack(audio, lrcFile);
    }
  };

  return (
    <section
      aria-label="Music queue"
      onDragOver={(e) => {
        if (canAddSongs) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!canAddSongs) return;
        e.preventDefault();
        handleFilesSelected(e.dataTransfer.files);
      }}
      className="bg-white border-[1.5px] border-[#1a1a1a] shadow-[10px_10px_0_rgba(26,26,26,0.08)] p-5 flex flex-col gap-4 h-full"
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#1a1a1a]/12">
        <div className="flex items-center gap-2.5">
          <ListMusic className="w-5 h-5 text-[#d44d44]" aria-hidden="true" />
          <h2 className="font-display italic text-2xl font-semibold text-[#1a1a1a]">Queue</h2>
        </div>
        <span className="text-xs font-mono tabular-nums text-[#1a1a1a]/60">
          {queue.length} {queue.length === 1 ? 'track' : 'tracks'}
        </span>
      </div>

      {canAddSongs && (
        <div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".mp3,.m4a,.aac,.wav,.ogg,.flac,.lrc,audio/*"
            className="hidden"
            onChange={(e) => {
              handleFilesSelected(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="w-full min-h-[50px] px-4 py-3 border border-dashed border-[#1a1a1a]/45 bg-[#f2efeb] hover:border-[#d44d44] hover:text-[#d44d44] text-[#1a1a1a] text-xs font-mono uppercase tracking-wider font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
          >
            {uploading ? (
              <>
                <Upload className="w-4 h-4 animate-bounce" aria-hidden="true" />
                <span>Uploading & reading ID3 tags…</span>
              </>
            ) : (
              <>
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>Add Audio Files</span>
              </>
            )}
          </button>
          <p className="mt-2 font-mono text-[10px] text-[#1a1a1a]/55 text-center">
            Max {maxFileSizeMb} MB/track · MP3, M4A, WAV + optional .lrc
          </p>
        </div>
      )}

      {uploadError && (
        <div
          role="alert"
          className="p-3 border border-[#d44d44] bg-[#d44d44]/8 text-xs text-[#1a1a1a]"
        >
          {uploadError}
        </div>
      )}

      {queue.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center py-8 px-4 space-y-3">
          <ListMusic className="w-8 h-8 text-[#1a1a1a]/30" aria-hidden="true" />
          <p className="font-display italic text-xl text-[#1a1a1a]">Queue is empty</p>
          <p className="text-xs text-[#1a1a1a]/60 max-w-xs leading-relaxed">
            {canAddSongs
              ? 'Upload local audio tracks from your phone or laptop to sync across all devices.'
              : 'Only the host can add songs right now.'}
          </p>
          {canAddSongs && (
            <button
              type="button"
              disabled={uploading}
              onClick={onLoadSampleBeat}
              className="mt-1 min-h-[42px] px-4 bg-[#1a1a1a] hover:bg-[#d44d44] text-white font-mono text-[11px] uppercase tracking-wider transition-colors disabled:opacity-50"
            >
              Load 120 BPM Test Beat
            </button>
          )}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={queue.map((t) => t.id)} strategy={verticalListSortingStrategy}>
              {queue.map((track) => (
                <SortableTrackRow
                  key={track.id}
                  track={track}
                  isActive={track.id === activeTrackId}
                  isPlaying={isPlaying}
                  canReorder={canControl}
                  canRemove={canAddSongs}
                  isBookmarked={Boolean(savedTrackIds?.has(`trk_${track.id}`))}
                  onBookmark={onBookmarkTrack ? () => onBookmarkTrack(track) : undefined}
                  onSelect={() => onSelectTrack(track.id)}
                  onRemove={() => onRemoveTrack(track.id)}
                  onAttachLrc={(file) => onAttachLrc(track.id, file)}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>
      )}
    </section>
  );
};
