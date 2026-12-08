using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

namespace MemoV2
{
    static class HostSelfTests
    {
        static int passed = 0;

        static void Assert(bool cond, string msg)
        {
            if (!cond) throw new Exception("Assertion failed: " + msg);
        }

        static void Run(string name, Action body)
        {
            body();
            passed++;
            Console.WriteLine("PASS: " + name);
        }

        static int Main()
        {
            try
            {
                Run("FolderMediaFiles encrypt/decrypt, tamper detection, and orphan cleanup", TestFolderMediaFiles);
                Run("UrlMetadataFetcher SSRF protection and meta/GBK decoding", TestUrlMetadataFetcher);
                Run("AppleNotesImporter Zip Slip defense and local asset boundary", TestAppleNotesImporter);
                Run("StoreRepository durable save, secureBackup, and empty-store migration", TestStoreRepository);
                Run("MediaServer data URI export for plain and encrypted images", TestMediaServer);
                Run("DesktopNoteForm ownership keeps child controls and owned modal dialogs matched", TestDesktopNoteOwnership);
                Console.WriteLine("ALL HOST TESTS PASSED (" + passed + ")");
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("HOST TEST FAILED: " + ex);
                return 1;
            }
        }

        static string NewTempDir()
        {
            string d = Path.Combine(Path.GetTempPath(), "memo_host_test_" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(d);
            return d;
        }

        static void TestFolderMediaFiles()
        {
            string dir = NewTempDir();
            try
            {
                FolderMediaFiles fm = new FolderMediaFiles();
                byte[] key = new byte[32];
                for (int i = 0; i < 32; i++) key[i] = (byte)(i + 1);
                fm.SetKey(Convert.ToBase64String(key));

                string n1 = "20261207_120000_aabbccdd.png";
                string n2 = "20261207_120001_11223344.png";
                string orphanPlain = "20261207_120002_deadbeef.png";
                string orphanSealed = "20261207_120003_cafebabe.png";
                byte[] payload = Encoding.UTF8.GetBytes("fake-png-bytes-1234567890");

                using (MemoryStream ms = new MemoryStream(payload)) fm.Write(dir, n1, ms, true);
                Assert(!File.Exists(FolderMediaFiles.PlainPath(dir, n1)), "encrypted file must not exist as plain");
                Assert(File.Exists(FolderMediaFiles.SealedPath(dir, n1)), "encrypted file must exist as .memoenc");
                byte[] roundtrip = fm.ReadAllBytes(dir, n1);
                Assert(Convert.ToBase64String(roundtrip) == Convert.ToBase64String(payload), "roundtrip bytes must match");

                // Tamper ciphertext and expect CryptographicException
                string sealedPath = FolderMediaFiles.SealedPath(dir, n1);
                byte[] raw = File.ReadAllBytes(sealedPath);
                raw[raw.Length - 1] ^= 0xFF;
                File.WriteAllBytes(sealedPath, raw);
                bool tamperCaught = false;
                try { fm.ReadAllBytes(dir, n1); } catch (CryptographicException) { tamperCaught = true; }
                Assert(tamperCaught, "tampered .memoenc must throw CryptographicException");

                // Restore valid n1, write n2 plain, plus two orphans
                using (MemoryStream ms = new MemoryStream(payload)) fm.Write(dir, n1, ms, true);
                using (MemoryStream ms = new MemoryStream(payload)) fm.Write(dir, n2, ms, false);
                using (MemoryStream ms = new MemoryStream(payload)) fm.Write(dir, orphanPlain, ms, false);
                using (MemoryStream ms = new MemoryStream(payload)) fm.Write(dir, orphanSealed, ms, true);

                Dictionary<string, object> gc = fm.CleanupOrphans(dir, new string[] { n1, n2 }, TimeSpan.Zero);
                Assert(Convert.ToInt32(gc["deletedCount"]) == 2, "must delete exactly 2 orphan files");
                Assert(File.Exists(FolderMediaFiles.SealedPath(dir, n1)), "referenced sealed file must remain");
                Assert(File.Exists(FolderMediaFiles.PlainPath(dir, n2)), "referenced plain file must remain");
                Assert(!File.Exists(FolderMediaFiles.PlainPath(dir, orphanPlain)), "orphan plain must be deleted");
                Assert(!File.Exists(FolderMediaFiles.SealedPath(dir, orphanSealed)), "orphan sealed must be deleted");
            }
            finally { try { Directory.Delete(dir, true); } catch { } }
        }

        static void TestUrlMetadataFetcher()
        {
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("127.0.0.1")), "block loopback");
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("10.0.0.5")), "block 10/8");
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("172.16.1.1")), "block 172.16/12");
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("192.168.1.1")), "block 192.168/16");
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("169.254.169.254")), "block cloud metadata IP");
            Assert(UrlMetadataFetcher.IsBlockedIp(IPAddress.IPv6Loopback), "block ::1");
            Assert(!UrlMetadataFetcher.IsBlockedIp(IPAddress.Parse("93.184.216.34")), "allow public IP");

            Assert(!UrlMetadataFetcher.IsSafePublicHttpUri(new Uri("file:///C:/Windows/win.ini")), "block file://");
            Assert(!UrlMetadataFetcher.IsSafePublicHttpUri(new Uri("http://localhost:8080/")), "block localhost");
            Assert(!UrlMetadataFetcher.IsSafePublicHttpUri(new Uri("http://127.0.0.1/admin")), "block 127.0.0.1");

            // Test reversed attribute order in <meta> and GB18030 decoding
            string gbkHtml = "<html><head><meta charset=\"gbk\"><meta content=\"反序标题\" property=\"og:title\"><meta content=\"中文简介\" name=\"description\"></head></html>";
            byte[] gbkBytes = Encoding.GetEncoding("gb18030").GetBytes(gbkHtml);
            string decoded = UrlMetadataFetcher.DecodeHtmlBytes(gbkBytes, gbkBytes.Length, null);
            Dictionary<string, object> meta = new Dictionary<string, object>();
            UrlMetadataFetcher.ExtractHtmlMeta(decoded, meta);
            Assert(Convert.ToString(meta["title"]) == "反序标题", "reversed og:title must parse");
            Assert(Convert.ToString(meta["desc"]) == "中文简介", "GBK meta description must decode cleanly");
        }

        static void TestAppleNotesImporter()
        {
            string dir = NewTempDir();
            try
            {
                // Zip Slip payload test
                string badZip = Path.Combine(dir, "evil.zip");
                using (FileStream fs = File.Create(badZip))
                using (ZipArchive za = new ZipArchive(fs, ZipArchiveMode.Create))
                {
                    ZipArchiveEntry entry = za.CreateEntry("../../pwned.txt");
                    using (StreamWriter sw = new StreamWriter(entry.Open())) sw.Write("evil");
                }
                string outDir = Path.Combine(dir, "extract");
                bool zipSlipBlocked = false;
                try { AppleNotesImporter.SafeExtractZip(badZip, outDir); }
                catch (InvalidDataException) { zipSlipBlocked = true; }
                Assert(zipSlipBlocked, "Zip Slip must be rejected");
                Assert(!File.Exists(Path.Combine(dir, "pwned.txt")), "Escaped file must not exist");

                // Safe local asset resolution boundary test
                string importRoot = Path.Combine(dir, "notes");
                string sub = Path.Combine(importRoot, "attachments");
                Directory.CreateDirectory(sub);
                string okImg = Path.Combine(sub, "pic.png");
                string outsideSecret = Path.Combine(dir, "secret.png");
                File.WriteAllText(okImg, "ok");
                File.WriteAllText(outsideSecret, "secret");

                Assert(AppleNotesImporter.ResolveSafeLocalAsset("attachments/pic.png", importRoot, importRoot) == okImg, "in-tree relative asset allowed");
                Assert(AppleNotesImporter.ResolveSafeLocalAsset("../secret.png", importRoot, importRoot) == null, "parent traversal blocked");
                Assert(AppleNotesImporter.ResolveSafeLocalAsset("file:///" + outsideSecret.Replace('\\', '/'), importRoot, importRoot) == null, "file:// URL blocked");
            }
            finally { try { Directory.Delete(dir, true); } catch { } }
        }

        static void TestStoreRepository()
        {
            string baseDir = NewTempDir();
            string appDir = Path.Combine(baseDir, "app");
            string targetDir = NewTempDir();
            Directory.CreateDirectory(appDir);
            try
            {
                StoreRepository repo = new StoreRepository(baseDir, appDir);
                // Migration before any store.json is created must succeed
                repo.MigrateDataDir(targetDir);
                Assert(string.Equals(repo.DataDir, Program.NormalizeDir(targetDir), StringComparison.OrdinalIgnoreCase), "dataDir updated after empty migration");

                repo.SaveStore("{\"v\":1}", false, false);
                Assert(File.ReadAllText(repo.StorePath) == "{\"v\":1}", "store saved");
                repo.SaveStore("{\"v\":2}", false, false);
                Assert(File.ReadAllText(repo.StorePath) == "{\"v\":2}", "store updated");
                Assert(File.ReadAllText(repo.BackupPath) == "{\"v\":1}", "previous rotated to backup");
                repo.SaveStore("{\"v\":3,\"enc\":true}", true, false);
                Assert(File.ReadAllText(repo.BackupPath) == "{\"v\":3,\"enc\":true}", "secureBackup must overwrite old plaintext backup");
            }
            finally
            {
                try { Directory.Delete(baseDir, true); } catch { }
                try { Directory.Delete(targetDir, true); } catch { }
            }
        }

        static void TestMediaServer()
        {
            string dir = NewTempDir();
            try
            {
                FolderMediaFiles fm = new FolderMediaFiles();
                byte[] key = new byte[32];
                for (int i = 0; i < 32; i++) key[i] = 7;
                fm.SetKey(Convert.ToBase64String(key));
                MediaServer server = new MediaServer(fm, delegate { return dir; });

                string imgName = "20261207_130000_01020304.png";
                byte[] bytes = new byte[] { 137, 80, 78, 71 };
                using (MemoryStream ms = new MemoryStream(bytes)) fm.Write(dir, imgName, ms, true);

                Dictionary<string, string> uris = server.ReadAsDataUris(new string[] { imgName });
                Assert(uris.ContainsKey(imgName) && uris[imgName].StartsWith("data:image/png;base64,"), "encrypted image should export as data URI");

                // Safe MIME allowlist & XSS-safe fallback for executable web types
                Assert(MediaServer.GetMimeType("song.ogg") == "audio/ogg", "ogg mime");
                Assert(MediaServer.GetMimeType("clip.webm") == "video/webm", "webm mime");
                Assert(MediaServer.GetMimeType("data.csv") == "text/plain; charset=utf-8", "csv served as safe text/plain");
                Assert(MediaServer.GetMimeType("evil.html") == "application/octet-stream", "html must not be served as text/html");
                Assert(MediaServer.GetMimeType("evil.svg") == "application/octet-stream", "svg must not be served as image/svg+xml");

                // SaveMediaAs decrypts sealed media cleanly
                string exported = Path.Combine(dir, "exported.png");
                server.SaveMediaAs(imgName, exported);
                byte[] outBytes = File.ReadAllBytes(exported);
                Assert(outBytes.Length == bytes.Length && outBytes[0] == 137 && outBytes[3] == 71, "SaveMediaAs decrypted bytes match");

                // ReadMediaBytes + BuildClipboardImagePayload produces valid opaque Bitmap + lossless PNG stream from encrypted PNG
                byte[] realPng;
                using (Bitmap sample = new Bitmap(8, 6, PixelFormat.Format32bppArgb))
                using (MemoryStream ms = new MemoryStream())
                {
                    sample.SetPixel(0, 0, Color.FromArgb(0, 0, 0, 0));
                    sample.SetPixel(1, 1, Color.FromArgb(255, 20, 120, 240));
                    sample.Save(ms, ImageFormat.Png);
                    realPng = ms.ToArray();
                }
                string sealedPngName = "20261208_000100_aabbccdd.png";
                using (MemoryStream ms = new MemoryStream(realPng)) fm.Write(dir, sealedPngName, ms, true);
                byte[] decrypted = server.ReadMediaBytes(sealedPngName);
                Bitmap clipBmp = null;
                MemoryStream clipPng = null;
                try
                {
                    MainForm.BuildClipboardImagePayload(decrypted, out clipBmp, out clipPng);
                    Assert(clipBmp != null && clipBmp.Width == 8 && clipBmp.Height == 6, "clipboard bitmap dimensions match");
                    Assert(clipBmp.GetPixel(0, 0).R == 255 && clipBmp.GetPixel(0, 0).G == 255 && clipBmp.GetPixel(0, 0).B == 255, "transparent pixel composited onto white for CF_BITMAP");
                    Assert(clipPng != null && clipPng.Length > 8, "lossless PNG clipboard stream generated");
                }
                finally
                {
                    if (clipPng != null) clipPng.Dispose();
                    if (clipBmp != null) clipBmp.Dispose();
                }
            }
            finally { try { Directory.Delete(dir, true); } catch { } }
        }

        static void TestDesktopNoteOwnership()
        {
            using (Form sticky = new Form { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000), Size = new Size(10, 10) })
            using (Panel childPanel = new Panel { Dock = DockStyle.Fill })
            using (Form ownedDlg = new Form { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000), Size = new Size(10, 10) })
            using (Form nestedDlg = new Form { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000), Size = new Size(10, 10) })
            using (Form otherWin = new Form { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000), Size = new Size(10, 10) })
            {
                sticky.Controls.Add(childPanel);
                IntPtr stickyHandle = sticky.Handle;
                IntPtr childHandle = childPanel.Handle;
                ownedDlg.Owner = sticky;
                IntPtr ownedHandle = ownedDlg.Handle;
                nestedDlg.Owner = ownedDlg;
                IntPtr nestedHandle = nestedDlg.Handle;
                IntPtr otherHandle = otherWin.Handle;

                Assert(DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, stickyHandle), "self handle must match");
                Assert(DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, childHandle), "child control handle must match");
                Assert(DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, ownedHandle), "owned modal dialog must match");
                Assert(DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, nestedHandle), "nested owned prompt must match");
                Assert(!DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, otherHandle), "unrelated window must not match");
                Assert(!DesktopNoteForm.IsSameOrOwnedWindow(stickyHandle, IntPtr.Zero), "zero handle must not match");
            }
        }
    }
}
