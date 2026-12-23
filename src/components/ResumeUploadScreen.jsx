import React, { useState, useRef } from 'react';
import {
  UploadCloud,
  FileText,
  Trash2,
  CheckCircle2,
  AlertCircle,
  FileCode,
  Loader2,
  ChevronRight,
  RotateCcw
} from 'lucide-react';
import toast from 'react-hot-toast';
import JobTitleAutocomplete from './JobTitleAutocomplete';
import DraftStatusBanner from './DraftStatusBanner';
import { uploadResumes } from '../services/api';
import { composeJobDescriptionText } from '../utils/jobFormat';

const ALLOWED_EXT = ['.pdf', '.docx'];

export default function ResumeUploadScreen({
  jobData,
  setJobData,
  jobMasters = [],
  selectedJobMaster = null,
  onSelectJobMaster,
  onClearJobMaster,
  onReloadJobMaster,
  onAnalyze,
  uploadedFiles,
  setUploadedFiles,
  backendOnline = true,
  onRetryConnection,
  assistantDraft = null,
  onDiscardAssistantDraft = null
}) {
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');
  const fileInputRef = useRef(null);

  const steps = [
    'Uploading resumes and extracting document text...',
    'Analyzing job description criteria...',
    'Evaluating candidates against job requirements...',
    'Verifying resume evidence and calculating Job Fit Scores...'
  ];

  const activeJobs = jobMasters.filter((j) => j.status === 'active');

  const masterComposedDesc = selectedJobMaster ? composeJobDescriptionText(selectedJobMaster) : '';
  const isModifiedFromMaster = Boolean(
    selectedJobMaster &&
    (jobData.title.trim() !== selectedJobMaster.job_title.trim() ||
      jobData.description.trim() !== masterComposedDesc.trim())
  );

  const workflowSteps = [
    {
      num: 1,
      label: 'Select Job Title',
      done: Boolean(jobData.title.trim())
    },
    {
      num: 2,
      label: 'Review Job Description',
      done: Boolean(jobData.title.trim() && jobData.description.trim())
    },
    {
      num: 3,
      label: 'Upload Resumes',
      done: uploadedFiles.length > 0,
      active: isProcessing
    }
  ];

  const formatFileSize = (bytes) => {
    if (bytes === 0) return '0 KB';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
  };

  const processFiles = (filesList) => {
    setErrorMessage('');
    const all = Array.from(filesList);
    const accepted = all.filter((f) =>
      ALLOWED_EXT.some((ext) => f.name.toLowerCase().endsWith(ext))
    );
    const rejected = all.filter((f) => !accepted.includes(f));
    if (rejected.length) {
      const msg = `Skipped ${rejected.map((f) => f.name).join(', ')} — only PDF and DOCX files are supported.`;
      setErrorMessage(msg);
      toast.error(msg);
    }
    if (!accepted.length) return;

    const newFiles = accepted.map((file, idx) => ({
      id: `file-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      size: formatFileSize(file.size),
      rawSize: file.size,
      rawFile: file,
      type: file.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'docx'
    }));
    setUploadedFiles((prev) => [...prev, ...newFiles]);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => setIsDragging(false);

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files?.length) processFiles(e.dataTransfer.files);
  };

  const handleFileSelect = (e) => {
    if (e.target.files?.length) {
      processFiles(e.target.files);
      e.target.value = '';
    }
  };

  const removeFile = (id) => {
    setUploadedFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const clearAllFiles = () => {
    setUploadedFiles([]);
    setErrorMessage('');
  };

  const handleUploadAndScreen = async () => {
    if (!jobData.title.trim() || !jobData.description.trim()) {
      const msg = 'Please select or enter a Job Title and Job Description before uploading.';
      setErrorMessage(msg);
      toast.error(msg);
      return;
    }
    const realFiles = uploadedFiles.filter((f) => f.rawFile).map((f) => f.rawFile);
    if (realFiles.length === 0) {
      const msg = 'Please select at least one PDF or DOCX resume to upload.';
      setErrorMessage(msg);
      toast.error(msg);
      return;
    }

    setErrorMessage('');
    setIsProcessing(true);
    setProgress(10);
    setStepIndex(0);

    const stepTimer = setInterval(() => {
      setStepIndex((prev) => (prev < steps.length - 1 ? prev + 1 : prev));
    }, 2200);
    const progressTimer = setInterval(() => {
      setProgress((prev) => (prev < 92 ? prev + Math.max(1, Math.round((92 - prev) / 10)) : prev));
    }, 350);

    try {
      const result = await uploadResumes(realFiles, jobData);
      clearInterval(progressTimer);
      clearInterval(stepTimer);
      setProgress(100);
      setUploadedFiles([]);
      setIsProcessing(false);

      const fallbackCount = result.heuristic_fallback ? result.heuristic_fallback.length : 0;
      const errorCount = result.errors ? result.errors.length : 0;

      if (fallbackCount > 0) {
        toast(
          `Uploaded ${result.uploaded_count} resume(s). Keyword matching was used for ${fallbackCount} resume(s).`,
          { icon: '⚠️' }
        );
      } else {
        toast.success(`Uploaded and evaluated ${result.uploaded_count} resume(s). View results on Candidates.`);
      }

      if (errorCount > 0) {
        toast.error(`${errorCount} file(s) could not be parsed.`);
      }

      if (onAnalyze) await onAnalyze(result);
    } catch (err) {
      clearInterval(progressTimer);
      clearInterval(stepTimer);
      setIsProcessing(false);
      setProgress(0);
      const msg = err.message || 'Resume upload failed.';
      setErrorMessage(msg);
      toast.error(msg);
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {assistantDraft && assistantDraft.appliedToForm && (
        <DraftStatusBanner
          draft={assistantDraft}
          actionHint="Job Title and Description are populated for Resume Screening. Select PDF/DOCX resumes and manually click Analyze."
          onDiscard={onDiscardAssistantDraft}
        />
      )}
      {!backendOnline && (
        <div className="p-3.5 px-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
            <span>
              Backend service is unreachable. Start the FastAPI server to upload and screen resumes.
            </span>
          </div>
          {onRetryConnection && (
            <button
              type="button"
              onClick={onRetryConnection}
              className="px-3 py-1 rounded-lg bg-white border border-rose-200 text-rose-700 font-semibold hover:bg-rose-100 transition-colors"
            >
              Retry Connection
            </button>
          )}
        </div>
      )}

      {/* 3-Step Screening Flow */}
      <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs">
          {workflowSteps.map((st, idx) => (
            <React.Fragment key={st.num}>
              <div className="flex items-center gap-2">
                <span
                  className={`w-6 h-6 rounded-full text-[11px] font-bold flex items-center justify-center border ${st.active
                    ? 'bg-blue-600 text-white border-blue-600 animate-pulse'
                    : st.done
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-slate-100 text-slate-500 border-slate-200'
                    }`}
                >
                  {st.done && !st.active ? '✓' : st.num}
                </span>
                <span
                  className={`font-semibold ${st.active ? 'text-blue-700' : st.done ? 'text-slate-900' : 'text-slate-500'
                    }`}
                >
                  {st.label}
                </span>
              </div>
              {idx < workflowSteps.length - 1 && (
                <ChevronRight className="w-3.5 h-3.5 text-slate-300 hidden sm:inline" />
              )}
            </React.Fragment>
          ))}
        </div>
      </div>

      {/* Two-Column Screening Workspace: Job Description (Left) + Upload Resumes (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column (6 cols): Job Title Selection & Consolidated Job Description */}
        <div className="lg:col-span-6">
          <div className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200 shadow-xs space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <FileCode className="w-4 h-4 text-blue-600" />
                Job Description
              </h2>
              {selectedJobMaster && isModifiedFromMaster && onReloadJobMaster && (
                <button
                  type="button"
                  onClick={onReloadJobMaster}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reload Saved
                </button>
              )}
            </div>

            <div>
              <label
                htmlFor="job-title-input"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Job Title <span className="text-rose-500">*</span>
              </label>
              <JobTitleAutocomplete
                id="job-title-input"
                value={jobData.title}
                jobs={activeJobs}
                selectedJob={selectedJobMaster}
                onChangeText={(text) => setJobData({ ...jobData, title: text })}
                onSelectJob={(jm) => {
                  if (onSelectJobMaster) onSelectJobMaster(jm);
                }}
                onClear={() => {
                  if (onClearJobMaster) onClearJobMaster();
                  setJobData({ title: '', description: '', jobMasterId: null });
                }}
                placeholder="Search saved Job Titles or enter a role..."
                emptyText="No saved Job Titles in Job Master yet."
                allowCustomText={true}
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="job-desc-input"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Job Description &amp; Key Requirements <span className="text-rose-500">*</span>
                </label>
                <span className="text-[11px] text-slate-400">
                  {jobData.description ? `${jobData.description.length} chars` : '0 chars'}
                </span>
              </div>
              <textarea
                id="job-desc-input"
                rows={15}
                value={jobData.description}
                onChange={(e) => setJobData({ ...jobData, description: e.target.value })}
                placeholder="Select a Job Title above to load its Job Overview, Key Responsibilities, Required & Preferred Skills, Qualifications, Experience Requirements, and Additional Requirements — or enter details here."
                className="w-full px-3.5 py-3 rounded-xl border border-slate-200 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 leading-relaxed resize-y transition-all"
              />
            </div>
          </div>
        </div>

        {/* Right Column (6 cols): Resume Upload */}
        <div className="lg:col-span-6">
          <div className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200 shadow-xs space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <UploadCloud className="w-4 h-4 text-blue-600" />
                  Upload Resumes
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Upload PDF or DOCX resumes to evaluate against the selected Job Description.
                </p>
              </div>
              {uploadedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllFiles}
                  disabled={isProcessing}
                  className="text-xs font-medium text-rose-600 hover:text-rose-700 hover:underline disabled:opacity-50"
                >
                  Clear Queue
                </button>
              )}
            </div>

            {errorMessage && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
                  <span>{errorMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setErrorMessage('')}
                  className="text-rose-500 hover:text-rose-700 font-bold px-1"
                  aria-label="Dismiss error"
                >
                  ×
                </button>
              </div>
            )}

            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={() => !isProcessing && fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-xl p-8 text-center transition-colors flex flex-col items-center justify-center gap-2.5 ${isProcessing
                ? 'border-slate-200 bg-slate-50/70 cursor-not-allowed opacity-70'
                : isDragging
                  ? 'border-blue-500 bg-blue-50/50 cursor-pointer'
                  : 'border-slate-300 hover:border-blue-400 hover:bg-slate-50/70 cursor-pointer'
                }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.docx"
                onChange={handleFileSelect}
                className="hidden"
              />
              <div className="w-12 h-12 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600">
                <UploadCloud className="w-6 h-6" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-800">
                  Drag &amp; drop resumes here, or{' '}
                  <span className="text-blue-600 underline">browse files</span>
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  Supported formats: PDF and DOCX (batch upload supported)
                </p>
              </div>
            </div>

            {uploadedFiles.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700">
                    Queued Resumes ({uploadedFiles.length})
                  </span>
                  <span className="text-emerald-600 font-medium inline-flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Ready to upload
                  </span>
                </div>
                <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                  {uploadedFiles.map((file) => (
                    <div
                      key={file.id}
                      className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 bg-slate-50/70"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-blue-600 flex-shrink-0">
                          <FileText className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-800 truncate">{file.name}</p>
                          <p className="text-[11px] text-slate-400">
                            {file.size} · {file.type.toUpperCase()}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeFile(file.id)}
                        disabled={isProcessing}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors disabled:opacity-50"
                        title="Remove file"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {isProcessing && (
              <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-200 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-semibold text-blue-900">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 text-blue-600 animate-spin" />
                    {steps[stepIndex]}
                  </span>
                  <span>{progress}%</span>
                </div>
                <div className="w-full h-2 rounded-full bg-blue-100 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all duration-300"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              </div>
            )}

            <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <span className="text-xs text-slate-500">
                {uploadedFiles.length > 0
                  ? `${uploadedFiles.length} resume${uploadedFiles.length > 1 ? 's' : ''} ready for screening`
                  : 'Select PDF or DOCX files above to upload'}
              </span>
              <button
                type="button"
                onClick={handleUploadAndScreen}
                disabled={
                  uploadedFiles.length === 0 ||
                  !jobData.title.trim() ||
                  !jobData.description.trim() ||
                  isProcessing
                }
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-xs bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition-colors disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed"
              >
                {isProcessing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <UploadCloud className="w-4 h-4" />
                )}
                {isProcessing ? 'Processing...' : 'Upload & Evaluate'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
