"use client";

import { Share2, Link2, FileDown, Calendar, Save, FolderOpen } from "lucide-react";
import { useToast } from "@/components/Toast";
import {
  buildShareUrl,
  generateShareText,
  copyToClipboard,
  shareNative,
  exportToPDF,
  downloadICSFile,
} from "@/lib/share";
import type { StorageWriteResult } from "@/lib/storage";
import type { ItineraryStep, ChecklistItem, TripStyle } from "@/types";

interface Props {
  city: string;
  basecamp: string;
  tripStyle?: TripStyle;
  itinerary: ItineraryStep[];
  checklist: ChecklistItem[];
  tripDate?: Date;
  onSaveTrip?: () => StorageWriteResult;
  onOpenSavedTrips?: () => void;
  hasSavedTrips?: boolean;
}

export default function TripActions({
  city,
  basecamp,
  tripStyle = "culture",
  itinerary,
  checklist,
  tripDate = new Date(),
  onSaveTrip,
  onOpenSavedTrips,
  hasSavedTrips,
}: Props) {
  const { toast } = useToast();

  const handleShare = async () => {
    const text = generateShareText(city, basecamp, itinerary, checklist);

    const shared = await shareNative(city, text);
    if (!shared) {
      const copied = await copyToClipboard(text);
      if (copied) {
        toast.success("Itinerary copied to clipboard!");
      } else {
        toast.error("Failed to share");
      }
    }
  };

  const handleCopyShareLink = async () => {
    if (typeof window === "undefined") return;
    const urlResult = buildShareUrl(`${window.location.origin}${window.location.pathname}`, {
      city,
      basecamp,
      style: tripStyle,
      itinerary,
      checklist,
    });
    if (!urlResult.ok) {
      toast.error(urlResult.error);
      return;
    }
    const copied = await copyToClipboard(urlResult.url);
    if (copied) {
      toast.success("Shareable link copied!");
    } else {
      toast.error("Failed to copy share link");
    }
  };

  const handleExportPDF = () => {
    const opened = exportToPDF(city, basecamp, itinerary, checklist);
    if (opened) {
      toast.success("Printable itinerary opened — press Ctrl/Cmd+P to save as PDF");
    } else {
      toast.error("Unable to open printable itinerary");
    }
  };

  const handleAddToCalendar = () => {
    downloadICSFile(city, itinerary, tripDate);
    toast.success("Calendar file downloaded");
  };

  const handleSave = () => {
    if (onSaveTrip) {
      const result = onSaveTrip();
      if (result.ok) {
        toast.success("Trip saved!");
      } else if (result.quotaExceeded) {
        toast.error("Storage full — could not save trip");
      } else {
        toast.error(result.error || "Could not save trip");
      }
    }
  };

  return (
    <div className="flex items-center gap-1">
      {/* Share Text */}
      <button
        onClick={() => void handleShare()}
        className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200 transition"
        title="Share"
      >
        <Share2 size={14} />
      </button>

      {/* Copy Share Link */}
      <button
        onClick={() => void handleCopyShareLink()}
        className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200 transition"
        title="Copy Share Link"
      >
        <Link2 size={14} />
      </button>

      {/* Export PDF */}
      <button
        onClick={handleExportPDF}
        className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200 transition"
        title="Export PDF"
      >
        <FileDown size={14} />
      </button>

      {/* Add to Calendar */}
      <button
        onClick={handleAddToCalendar}
        className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200 transition"
        title="Add to Calendar"
      >
        <Calendar size={14} />
      </button>

      {/* Save Trip */}
      {onSaveTrip && (
        <button
          onClick={handleSave}
          className="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center text-blue-600 hover:bg-blue-200 transition"
          title="Save Trip"
        >
          <Save size={14} />
        </button>
      )}

      {/* Open Saved Trips */}
      {onOpenSavedTrips && hasSavedTrips && (
        <button
          onClick={onOpenSavedTrips}
          className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200 transition"
          title="My Trips"
        >
          <FolderOpen size={14} />
        </button>
      )}
    </div>
  );
}
