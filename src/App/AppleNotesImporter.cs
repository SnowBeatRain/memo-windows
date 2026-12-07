using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

namespace MemoV2
{
    internal sealed class AppleNotesImporter
    {
        const int MaxZipEntries = 10000;
        const long MaxSingleFileBytes = 200L * 1024L * 1024L;
        const long MaxTotalExtractBytes = 2L * 1024L * 1024L * 1024L;

        readonly MediaServer mediaServer;
        readonly FolderMediaFiles folderMedia;
        readonly Func<string> getMediaDir;

        public AppleNotesImporter(MediaServer mediaServer, FolderMediaFiles folderMedia, Func<string> getMediaDir)
        {
            this.mediaServer = mediaServer;
            this.folderMedia = folderMedia;
            this.getMediaDir = getMediaDir;
        }

        public static void SafeExtractZip(string zipPath, string destDir)
        {
            string normalizedDest = Path.GetFullPath(destDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string destPrefix = normalizedDest + Path.DirectorySeparatorChar;
            Directory.CreateDirectory(normalizedDest);

            long totalWritten = 0;
            int count = 0;
            byte[] buffer = new byte[81920];

            using (ZipArchive zip = ZipFile.OpenRead(zipPath))
            {
                foreach (ZipArchiveEntry entry in zip.Entries)
                {
                    count++;
                    if (count > MaxZipEntries)
                        throw new InvalidDataException("压缩包中的文件数量超过安全上限。");

                    string fullDest = Path.GetFullPath(Path.Combine(normalizedDest, entry.FullName));
                    if (!fullDest.StartsWith(destPrefix, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("压缩包包含不安全的路径穿越条目：" + entry.FullName);

                    if (string.IsNullOrEmpty(entry.Name))
                    {
                        Directory.CreateDirectory(fullDest);
                        continue;
                    }

                    string parent = Path.GetDirectoryName(fullDest);
                    Directory.CreateDirectory(parent);
                    if ((File.GetAttributes(parent) & FileAttributes.ReparsePoint) != 0)
                        throw new InvalidDataException("解压目录中存在符号链接。");

                    using (Stream src = entry.Open())
                    using (FileStream dst = new FileStream(fullDest, FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        long fileWritten = 0;
                        int read;
                        while ((read = src.Read(buffer, 0, buffer.Length)) > 0)
                        {
                            fileWritten += read;
                            totalWritten += read;
                            if (fileWritten > MaxSingleFileBytes || totalWritten > MaxTotalExtractBytes)
                                throw new InvalidDataException("压缩包解压体积超过安全上限。");
                            dst.Write(buffer, 0, read);
                        }
                    }
                }
            }
        }

        public List<Dictionary<string, object>> ImportZip(string zipPath, bool privateMedia)
        {
            List<Dictionary<string, object>> notesOut = new List<Dictionary<string, object>>();
            ImportFromZipArchive(zipPath, notesOut, privateMedia);
            return notesOut;
        }

        public List<Dictionary<string, object>> ImportFolder(string folderPath, bool privateMedia)
        {
            List<Dictionary<string, object>> notesOut = new List<Dictionary<string, object>>();
            ImportDirectoryTree(folderPath, folderPath, notesOut, privateMedia);
            return notesOut;
        }

        public List<Dictionary<string, object>> ImportFiles(string[] filePaths, bool privateMedia)
        {
            List<Dictionary<string, object>> notesOut = new List<Dictionary<string, object>>();
            if (filePaths == null) return notesOut;
            foreach (string src in filePaths)
            {
                try
                {
                    if (src.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                    {
                        ImportFromZipArchive(src, notesOut, privateMedia);
                    }
                    else
                    {
                        string allowedRoot = Path.GetDirectoryName(src);
                        Dictionary<string, object> n = ParseSingleNoteFile(src, allowedRoot, new string[0], null, privateMedia);
                        if (n != null) notesOut.Add(n);
                    }
                }
                catch { }
            }
            return notesOut;
        }

        void ImportFromZipArchive(string zipPath, List<Dictionary<string, object>> notesOut, bool privateMedia)
        {
            string tempDir = Path.Combine(Path.GetTempPath(), "memo_import_" + Guid.NewGuid().ToString("N").Substring(0, 8));
            try
            {
                SafeExtractZip(zipPath, tempDir);
                ImportDirectoryTree(tempDir, tempDir, notesOut, privateMedia);
            }
            finally
            {
                try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true); } catch { }
            }
        }

        void ImportDirectoryTree(string rootDir, string currentDir, List<Dictionary<string, object>> notesOut, bool privateMedia)
        {
            string dirName = Path.GetFileName(currentDir);
            if (dirName.StartsWith(".") || string.Equals(dirName, "__MACOSX", StringComparison.OrdinalIgnoreCase)) return;

            // 1. macOS .rtfd 富文本包文件夹
            if (currentDir.EndsWith(".rtfd", StringComparison.OrdinalIgnoreCase))
            {
                string rtfMain = Path.Combine(currentDir, "TXT.rtf");
                if (!File.Exists(rtfMain))
                {
                    string[] rtfFiles = Directory.GetFiles(currentDir, "*.rtf");
                    if (rtfFiles.Length > 0) rtfMain = rtfFiles[0];
                }
                if (File.Exists(rtfMain))
                {
                    string[] folderChain = GetRelativeFolderChain(rootDir, Path.GetDirectoryName(currentDir));
                    HashSet<string> usedAssets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    usedAssets.Add(rtfMain);
                    Dictionary<string, object> note = ParseSingleNoteFile(rtfMain, rootDir, folderChain, usedAssets, privateMedia);
                    if (note != null)
                    {
                        note["name"] = Path.GetFileNameWithoutExtension(currentDir);
                        AttachRemainingSiblingMedia(currentDir, usedAssets, note, privateMedia);
                        notesOut.Add(note);
                    }
                }
                return;
            }

            // 2. 扫描当前目录笔记正文文件
            string[] allFiles = Directory.GetFiles(currentDir);
            List<string> noteFiles = new List<string>();
            foreach (string f in allFiles)
            {
                string fn = Path.GetFileName(f);
                if (fn.StartsWith("._") || fn.StartsWith(".")) continue;
                string ext = Path.GetExtension(f).ToLowerInvariant();
                if (ext == ".html" || ext == ".htm" || ext == ".md" || ext == ".markdown" || ext == ".rtf" || ext == ".txt")
                    noteFiles.Add(f);
            }

            string[] subDirs = Directory.GetDirectories(currentDir);
            bool singleNoteBundle = (noteFiles.Count == 1);
            HashSet<string> referencedFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (string nf in noteFiles)
            {
                referencedFiles.Add(nf);
                string folderRefDir = currentDir;
                if (singleNoteBundle && !string.Equals(Program.NormalizeDir(rootDir), Program.NormalizeDir(currentDir), StringComparison.OrdinalIgnoreCase))
                {
                    string parentName = Path.GetFileName(currentDir);
                    string fileBase = Path.GetFileNameWithoutExtension(nf);
                    if (string.Equals(parentName, fileBase, StringComparison.OrdinalIgnoreCase))
                        folderRefDir = Path.GetDirectoryName(currentDir);
                }

                string[] folderChain = GetRelativeFolderChain(rootDir, folderRefDir);
                Dictionary<string, object> item = ParseSingleNoteFile(nf, rootDir, folderChain, referencedFiles, privateMedia);
                if (item != null)
                {
                    if (singleNoteBundle)
                    {
                        AttachRemainingSiblingMedia(currentDir, referencedFiles, item, privateMedia);
                        foreach (string sd in subDirs)
                        {
                            string sdn = Path.GetFileName(sd);
                            if (string.Equals(sdn, "attachments", StringComparison.OrdinalIgnoreCase) ||
                                string.Equals(sdn, "media", StringComparison.OrdinalIgnoreCase) ||
                                string.Equals(sdn, "images", StringComparison.OrdinalIgnoreCase))
                            {
                                AttachRemainingSiblingMedia(sd, referencedFiles, item, privateMedia);
                            }
                        }
                    }
                    notesOut.Add(item);
                }
            }

            foreach (string sd in subDirs)
            {
                string sdn = Path.GetFileName(sd);
                if (singleNoteBundle && (
                    string.Equals(sdn, "attachments", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(sdn, "media", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(sdn, "images", StringComparison.OrdinalIgnoreCase)))
                {
                    continue;
                }
                ImportDirectoryTree(rootDir, sd, notesOut, privateMedia);
            }
        }

        static string[] GetRelativeFolderChain(string rootDir, string targetDir)
        {
            rootDir = Program.NormalizeDir(rootDir);
            targetDir = Program.NormalizeDir(targetDir);
            if (string.IsNullOrEmpty(targetDir) || targetDir.Length <= rootDir.Length || !targetDir.StartsWith(rootDir, StringComparison.OrdinalIgnoreCase))
                return new string[0];
            string rel = targetDir.Substring(rootDir.Length).TrimStart('\\', '/');
            if (string.IsNullOrEmpty(rel)) return new string[0];
            string[] parts = rel.Split(new char[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries);
            List<string> filtered = new List<string>();
            foreach (string pt in parts)
            {
                if (filtered.Count == 0 && (string.Equals(pt, "iCloud Notes", StringComparison.OrdinalIgnoreCase) || string.Equals(pt, "Notes", StringComparison.OrdinalIgnoreCase)))
                    continue;
                filtered.Add(pt);
            }
            return filtered.ToArray();
        }

        static bool IsPathWithinRoot(string candidatePath, string allowedRoot)
        {
            if (string.IsNullOrEmpty(candidatePath) || string.IsNullOrEmpty(allowedRoot)) return false;
            string root = Program.NormalizeDir(allowedRoot);
            string prefix = root.EndsWith("\\", StringComparison.Ordinal) ? root : (root + "\\");
            string full = Path.GetFullPath(candidatePath);
            return full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
        }

        public static string ResolveSafeLocalAsset(string rawSrc, string baseFolder, string allowedRoot)
        {
            if (string.IsNullOrWhiteSpace(rawSrc)) return null;
            string s = rawSrc.Trim();
            // Reject absolute URI schemes (including file://) and rooted paths to prevent arbitrary local file disclosure.
            if (s.IndexOf("://", StringComparison.Ordinal) >= 0 || s.StartsWith("file:", StringComparison.OrdinalIgnoreCase))
                return null;
            string cleanRel = Uri.UnescapeDataString(s).Replace('/', Path.DirectorySeparatorChar);
            if (Path.IsPathRooted(cleanRel)) return null;
            string candidate = Path.GetFullPath(Path.Combine(baseFolder, cleanRel));
            if (!IsPathWithinRoot(candidate, allowedRoot)) return null;
            return File.Exists(candidate) ? candidate : null;
        }

        Dictionary<string, object> ParseSingleNoteFile(string filePath, string allowedRoot, string[] folderChain, HashSet<string> usedAssets, bool privateMedia)
        {
            string ext = Path.GetExtension(filePath).ToLowerInvariant();
            string baseDirOfFile = Path.GetDirectoryName(filePath);
            DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            long created = (long)(File.GetCreationTimeUtc(filePath) - epoch).TotalMilliseconds;
            long modified = (long)(File.GetLastWriteTimeUtc(filePath) - epoch).TotalMilliseconds;
            if (created <= 0 || created > modified) created = modified;

            Dictionary<string, object> item = new Dictionary<string, object>();
            item["name"] = Path.GetFileNameWithoutExtension(filePath);
            item["folders"] = folderChain;
            item["created"] = created;
            item["modified"] = modified;
            item["extraAttachments"] = new List<Dictionary<string, object>>();

            if (ext == ".html" || ext == ".htm")
            {
                string rawHtml = File.ReadAllText(filePath, Encoding.UTF8);
                rawHtml = RewriteHtmlLocalImages(rawHtml, baseDirOfFile, allowedRoot, usedAssets, privateMedia);
                item["format"] = "html";
                item["content"] = rawHtml;
                return item;
            }
            if (ext == ".md" || ext == ".markdown")
            {
                string rawMd = File.ReadAllText(filePath, Encoding.UTF8);
                rawMd = RewriteMarkdownLocalImages(rawMd, baseDirOfFile, allowedRoot, usedAssets, privateMedia);
                item["format"] = "md";
                item["content"] = rawMd;
                return item;
            }
            if (ext == ".rtf")
            {
                item["format"] = "txt";
                item["content"] = ReadRtfPlainText(filePath);
                return item;
            }
            if (ext == ".txt")
            {
                item["format"] = "txt";
                item["content"] = File.ReadAllText(filePath, Encoding.UTF8);
                return item;
            }
            return null;
        }

        static string ReadRtfPlainText(string filePath)
        {
            if (System.Threading.Thread.CurrentThread.GetApartmentState() == System.Threading.ApartmentState.STA)
            {
                using (RichTextBox rtb = new RichTextBox())
                {
                    rtb.LoadFile(filePath, RichTextBoxStreamType.RichText);
                    return rtb.Text;
                }
            }
            string result = "";
            Exception err = null;
            System.Threading.Thread sta = new System.Threading.Thread(delegate()
            {
                try
                {
                    using (RichTextBox rtb = new RichTextBox())
                    {
                        rtb.LoadFile(filePath, RichTextBoxStreamType.RichText);
                        result = rtb.Text;
                    }
                }
                catch (Exception ex) { err = ex; }
            });
            sta.SetApartmentState(System.Threading.ApartmentState.STA);
            sta.Start();
            sta.Join();
            if (err != null) throw err;
            return result;
        }

        string RewriteHtmlLocalImages(string html, string baseFolder, string allowedRoot, HashSet<string> usedAssets, bool privateMedia)
        {
            return Regex.Replace(html, @"(<img\b[^>]*?\bsrc\s*=\s*)([""'])([^""']+)\2", delegate(Match m)
            {
                string prefix = m.Groups[1].Value;
                string quote = m.Groups[2].Value;
                string src = m.Groups[3].Value.Trim();
                if (src.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                    src.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                {
                    return m.Value;
                }
                Match dm = Regex.Match(src, @"^data:image/(png|jpe?g|gif|webp|bmp);base64,(.+)$", RegexOptions.IgnoreCase);
                if (dm.Success)
                {
                    try
                    {
                        string ext = dm.Groups[1].Value.ToLowerInvariant().Replace("jpeg", "jpg");
                        byte[] bytes = Convert.FromBase64String(dm.Groups[2].Value);
                        string fn = DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + "." + ext;
                        using (Stream data = new MemoryStream(bytes))
                            folderMedia.Write(getMediaDir(), fn, data, privateMedia);
                        return prefix + quote + "https://media.memo/" + fn + quote + " data-file=" + quote + fn + quote;
                    }
                    catch { return m.Value; }
                }

                try
                {
                    string candidate = ResolveSafeLocalAsset(src, baseFolder, allowedRoot);
                    if (candidate != null)
                    {
                        if (usedAssets != null) usedAssets.Add(candidate);
                        Dictionary<string, object> saved = mediaServer.CopyLocalFileToMedia(candidate, privateMedia);
                        return prefix + quote + Convert.ToString(saved["url"]) + quote + " data-file=" + quote + Convert.ToString(saved["fileName"]) + quote;
                    }
                }
                catch { }
                return m.Value;
            }, RegexOptions.IgnoreCase);
        }

        string RewriteMarkdownLocalImages(string md, string baseFolder, string allowedRoot, HashSet<string> usedAssets, bool privateMedia)
        {
            return Regex.Replace(md, @"!\[([^\]]*)\]\(([^)]+)\)", delegate(Match m)
            {
                string rawTarget = m.Groups[2].Value.Trim().Trim('<', '>');
                if (rawTarget.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                    rawTarget.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                {
                    return m.Value;
                }
                try
                {
                    string candidate = ResolveSafeLocalAsset(rawTarget, baseFolder, allowedRoot);
                    if (candidate != null)
                    {
                        if (usedAssets != null) usedAssets.Add(candidate);
                        Dictionary<string, object> saved = mediaServer.CopyLocalFileToMedia(candidate, privateMedia);
                        return "![" + m.Groups[1].Value + "](" + Convert.ToString(saved["url"]) + ")";
                    }
                }
                catch { }
                return m.Value;
            });
        }

        void AttachRemainingSiblingMedia(string folder, HashSet<string> usedAssets, Dictionary<string, object> noteItem, bool privateMedia)
        {
            if (!Directory.Exists(folder)) return;
            List<Dictionary<string, object>> extra = noteItem["extraAttachments"] as List<Dictionary<string, object>>;
            if (extra == null) return;

            foreach (string f in Directory.GetFiles(folder))
            {
                string fn = Path.GetFileName(f);
                if (fn.StartsWith(".") || fn.StartsWith("._")) continue;
                if (usedAssets != null && usedAssets.Contains(f)) continue;
                string ext = Path.GetExtension(f).ToLowerInvariant();
                if (ext == ".html" || ext == ".htm" || ext == ".md" || ext == ".markdown" || ext == ".rtf" || ext == ".txt" || ext == ".json" || ext == ".plist")
                    continue;
                try
                {
                    extra.Add(mediaServer.CopyLocalFileToMedia(f, privateMedia));
                    if (usedAssets != null) usedAssets.Add(f);
                }
                catch { }
            }
        }
    }
}
