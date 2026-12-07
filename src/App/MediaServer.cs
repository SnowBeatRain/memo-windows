using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

namespace MemoV2
{
    internal sealed class MediaServer
    {
        const string SecurityPolicyHeaders = "Cache-Control: no-store\r\nAccess-Control-Allow-Origin: https://app.memo\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Expose-Headers: Content-Range, Content-Length\r\nX-Content-Type-Options: nosniff\r\nAccept-Ranges: bytes";

        readonly FolderMediaFiles folderMedia;
        readonly Func<string> getMediaDir;

        public MediaServer(FolderMediaFiles folderMedia, Func<string> getMediaDir)
        {
            this.folderMedia = folderMedia;
            this.getMediaDir = getMediaDir;
        }

        public static string SafeExt(string fileNameOrExt)
        {
            string raw = fileNameOrExt ?? "";
            string ext = raw.StartsWith(".") ? raw : Path.GetExtension(raw);
            if (string.IsNullOrEmpty(ext)) return ".bin";
            ext = Regex.Replace(ext.ToLowerInvariant(), @"[^.a-z0-9]", "");
            return string.IsNullOrEmpty(ext) || ext == "." ? ".bin" : ext;
        }

        public static string GetMimeType(string fileName)
        {
            switch (Path.GetExtension(fileName ?? "").ToLowerInvariant())
            {
                case ".png": return "image/png";
                case ".jpg":
                case ".jpeg": return "image/jpeg";
                case ".webp": return "image/webp";
                case ".gif": return "image/gif";
                case ".bmp": return "image/bmp";
                case ".pdf": return "application/pdf";
                case ".mp3": return "audio/mpeg";
                case ".wav": return "audio/wav";
                case ".m4a": return "audio/mp4";
                case ".ogg": return "audio/ogg";
                case ".flac": return "audio/flac";
                case ".aac": return "audio/aac";
                case ".mp4": return "video/mp4";
                case ".webm": return "video/webm";
                case ".mov": return "video/quicktime";
                case ".txt":
                case ".md":
                case ".markdown":
                case ".json":
                case ".csv":
                case ".tsv":
                case ".log":
                case ".xml":
                case ".yaml":
                case ".yml":
                case ".ini":
                case ".conf":
                case ".toml":
                case ".js":
                case ".mjs":
                case ".cjs":
                case ".ts":
                case ".tsx":
                case ".jsx":
                case ".css":
                case ".sql":
                case ".py":
                case ".cs":
                case ".java":
                case ".go":
                case ".rs":
                case ".c":
                case ".h":
                case ".cpp":
                case ".hpp":
                case ".sh":
                case ".ps1":
                case ".bat":
                case ".cmd":
                case ".env":
                    return "text/plain; charset=utf-8";
                default: return "application/octet-stream";
            }
        }

        public Dictionary<string, object> CopyLocalFileToMedia(string srcPath, bool privateMedia)
        {
            string origName = Path.GetFileName(srcPath);
            string ext = SafeExt(origName);
            string fileName = DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + ext;
            long size;
            using (Stream src = File.OpenRead(srcPath))
            {
                size = src.Length;
                folderMedia.Write(getMediaDir(), fileName, src, privateMedia);
            }
            return BuildMediaRecord(fileName, origName, size, ext);
        }

        public Dictionary<string, object> SaveImageBase64(string extRaw, string base64, bool sketch, bool privateMedia)
        {
            string ext = (extRaw ?? "png").ToLowerInvariant().TrimStart('.');
            if (ext != "png" && ext != "jpg" && ext != "jpeg" && ext != "gif" && ext != "webp" && ext != "bmp")
                ext = "png";
            string prefix = sketch ? "sketch_" : "";
            byte[] bytes = Convert.FromBase64String(base64 ?? "");
            string fileName = prefix + DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + "." + ext;
            using (Stream src = new MemoryStream(bytes))
                folderMedia.Write(getMediaDir(), fileName, src, privateMedia);

            Dictionary<string, object> res = new Dictionary<string, object>();
            res["fileName"] = fileName;
            res["url"] = "https://media.memo/" + fileName;
            return res;
        }

        public Dictionary<string, object> SaveFileBase64(string origName, string base64, bool privateMedia)
        {
            string safeOrig = string.IsNullOrWhiteSpace(origName) ? "attachment.bin" : origName;
            string ext = SafeExt(safeOrig);
            byte[] bytes = Convert.FromBase64String(base64 ?? "");
            string fileName = DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + ext;
            using (Stream src = new MemoryStream(bytes))
                folderMedia.Write(getMediaDir(), fileName, src, privateMedia);
            return BuildMediaRecord(fileName, safeOrig, bytes.Length, ext);
        }

        static Dictionary<string, object> BuildMediaRecord(string fileName, string origName, long size, string ext)
        {
            Dictionary<string, object> item = new Dictionary<string, object>();
            item["fileName"] = fileName;
            item["origName"] = origName;
            item["size"] = size;
            item["ext"] = ext.TrimStart('.');
            item["url"] = "https://media.memo/" + fileName;
            return item;
        }

        public byte[] ReadMediaBytes(string fileName)
        {
            string fn = Path.GetFileName(fileName ?? "");
            if (string.IsNullOrEmpty(fn) || !FolderMediaFiles.IsValidMediaName(fn))
                throw new InvalidOperationException("无效的媒体文件名。");
            return folderMedia.ReadAllBytes(getMediaDir(), fn);
        }

        public void SaveMediaAs(string fileName, string destPath)
        {
            string fn = Path.GetFileName(fileName ?? "");
            if (string.IsNullOrEmpty(fn) || !FolderMediaFiles.IsValidMediaName(fn))
                throw new InvalidOperationException("无效的媒体文件名。");
            if (string.IsNullOrWhiteSpace(destPath))
                throw new InvalidOperationException("目标路径无效。");
            using (Stream clear = folderMedia.Read(getMediaDir(), fn))
            using (Stream output = File.Create(destPath))
            {
                clear.CopyTo(output);
            }
        }

        public Dictionary<string, string> ReadAsDataUris(IEnumerable<string> names)
        {
            Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            string dir = getMediaDir();
            if (names == null) return map;
            foreach (string raw in names)
            {
                if (string.IsNullOrEmpty(raw) || map.ContainsKey(raw)) continue;
                try
                {
                    string mime = GetMimeType(raw);
                    if (!mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase)) continue;
                    byte[] data = folderMedia.ReadAllBytes(dir, raw);
                    if (data.Length > 20 * 1024 * 1024) continue;
                    map[raw] = "data:" + mime + ";base64," + Convert.ToBase64String(data);
                }
                catch { }
            }
            return map;
        }

        sealed class PreparedResponse
        {
            public int StatusCode;
            public string ReasonPhrase;
            public string Headers;
            public Stream Content;
        }

        static bool TryParseByteRange(string header, long totalLength, out long start, out long end)
        {
            start = 0;
            end = totalLength - 1;
            if (string.IsNullOrEmpty(header) || totalLength <= 0) return false;
            Match m = Regex.Match(header.Trim(), @"\Abytes=(\d*)-(\d*)\z", RegexOptions.IgnoreCase);
            if (!m.Success) return false;
            string s1 = m.Groups[1].Value;
            string s2 = m.Groups[2].Value;
            if (s1.Length == 0 && s2.Length == 0) return false;
            if (s1.Length == 0)
            {
                long suffix;
                if (!long.TryParse(s2, out suffix) || suffix <= 0) return false;
                start = Math.Max(0, totalLength - suffix);
                end = totalLength - 1;
                return true;
            }
            if (!long.TryParse(s1, out start) || start < 0 || start >= totalLength) return false;
            if (s2.Length > 0)
            {
                if (!long.TryParse(s2, out end) || end < start) return false;
                if (end >= totalLength) end = totalLength - 1;
            }
            return true;
        }

        sealed class BoundedSubStream : Stream
        {
            readonly Stream inner;
            readonly long start;
            readonly long length;
            long pos;

            public BoundedSubStream(Stream inner, long start, long length)
            {
                this.inner = inner;
                this.start = start;
                this.length = length;
                this.inner.Position = start;
            }

            public override bool CanRead { get { return true; } }
            public override bool CanSeek { get { return true; } }
            public override bool CanWrite { get { return false; } }
            public override long Length { get { return length; } }
            public override long Position
            {
                get { return pos; }
                set
                {
                    if (value < 0 || value > length) throw new ArgumentOutOfRangeException("value");
                    pos = value;
                    inner.Position = start + pos;
                }
            }
            public override void Flush() { }
            public override int Read(byte[] buffer, int offset, int count)
            {
                long rem = length - pos;
                if (rem <= 0) return 0;
                int toRead = (int)Math.Min(count, rem);
                int n = inner.Read(buffer, offset, toRead);
                pos += n;
                return n;
            }
            public override long Seek(long offset, SeekOrigin origin)
            {
                long next = origin == SeekOrigin.Begin ? offset : origin == SeekOrigin.Current ? pos + offset : length + offset;
                Position = Math.Max(0, Math.Min(length, next));
                return pos;
            }
            public override void SetLength(long value) { throw new NotSupportedException(); }
            public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
            protected override void Dispose(bool disposing)
            {
                if (disposing) inner.Dispose();
                base.Dispose(disposing);
            }
        }

        // Serves https://media.memo/* asynchronously on a worker thread via WebView2 Deferral,
        // preventing large encrypted images/PDFs from stalling the WinForms UI thread.
        public void HandleWebResourceRequested(CoreWebView2WebResourceRequestedEventArgs e, CoreWebView2Environment env, Action<Action> marshalToUi)
        {
            if (string.Equals(e.Request.Method, "OPTIONS", StringComparison.OrdinalIgnoreCase))
            {
                if (env != null)
                    e.Response = env.CreateWebResourceResponse(null, 204, "No Content", SecurityPolicyHeaders);
                return;
            }
            string uriStr = e.Request.Uri;
            string rangeHeader = null;
            try
            {
                if (e.Request.Headers.Contains("Range")) rangeHeader = e.Request.Headers.GetHeader("Range");
            }
            catch { }

            string mediaDirSnapshot = getMediaDir();
            CoreWebView2Deferral deferral = e.GetDeferral();

            Task.Run(delegate
            {
                PreparedResponse prep = PrepareMediaResponse(mediaDirSnapshot, uriStr, rangeHeader);
                marshalToUi(delegate
                {
                    try
                    {
                        if (env != null)
                        {
                            e.Response = env.CreateWebResourceResponse(prep.Content, prep.StatusCode, prep.ReasonPhrase, prep.Headers);
                        }
                        else if (prep.Content != null)
                        {
                            prep.Content.Dispose();
                        }
                    }
                    catch
                    {
                        if (prep.Content != null) try { prep.Content.Dispose(); } catch { }
                    }
                    finally
                    {
                        try { deferral.Complete(); } catch { }
                    }
                });
            });
        }

        PreparedResponse PrepareMediaResponse(string mediaDir, string uriStr, string rangeHeader)
        {
            Stream content = null;
            try
            {
                string name = Uri.UnescapeDataString(new Uri(uriStr).AbsolutePath.Substring(1));
                content = folderMedia.Read(mediaDir, name);
                if (!content.CanSeek)
                {
                    using (Stream cipher = content)
                    {
                        MemoryStream ms = new MemoryStream();
                        cipher.CopyTo(ms);
                        ms.Position = 0;
                        content = ms;
                    }
                }

                string mime = GetMimeType(name);
                long totalLen = content.Length;
                long start, end;
                if (!string.IsNullOrEmpty(rangeHeader) && TryParseByteRange(rangeHeader, totalLen, out start, out end))
                {
                    long partLen = end - start + 1;
                    Stream slice = new BoundedSubStream(content, start, partLen);
                    string headers = SecurityPolicyHeaders +
                        "\r\nContent-Type: " + mime +
                        "\r\nContent-Length: " + partLen +
                        "\r\nContent-Range: bytes " + start + "-" + end + "/" + totalLen;
                    return new PreparedResponse
                    {
                        StatusCode = 206,
                        ReasonPhrase = "Partial Content",
                        Headers = headers,
                        Content = slice
                    };
                }

                string fullHeaders = SecurityPolicyHeaders + "\r\nContent-Type: " + mime + "\r\nContent-Length: " + totalLen;
                return new PreparedResponse
                {
                    StatusCode = 200,
                    ReasonPhrase = "OK",
                    Headers = fullHeaders,
                    Content = content
                };
            }
            catch
            {
                if (content != null) try { content.Dispose(); } catch { }
                return new PreparedResponse
                {
                    StatusCode = 404,
                    ReasonPhrase = "Not Found",
                    Headers = SecurityPolicyHeaders,
                    Content = null
                };
            }
        }
    }
}
