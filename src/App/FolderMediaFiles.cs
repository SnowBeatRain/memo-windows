using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace MemoV2
{
    // Encrypted media keep their original application URLs. Only their authenticated
    // ciphertext lives on disk. Names are bound to each file's authentication key.
    internal sealed class FolderMediaFiles
    {
        byte[] master;
        public void SetKey(string encoded)
        {
            byte[] next = string.IsNullOrEmpty(encoded) ? null : Convert.FromBase64String(encoded);
            if (next != null && next.Length != 32) throw new CryptographicException("附件密钥无效。");
            if (master != null) Array.Clear(master, 0, master.Length);
            master = next;
        }

        byte[] Derive(string purpose)
        {
            if (master == null) throw new InvalidOperationException("请先解锁文件夹。");
            using (HMACSHA256 hmac = new HMACSHA256(master))
                return hmac.ComputeHash(Encoding.UTF8.GetBytes("memo-folder-media/v1/" + purpose));
        }

        public static string PlainPath(string directory, string name)
        {
            if (!Regex.IsMatch(name ?? "", @"\A(?:sketch_)?[0-9]{8}_[0-9]{6}_[a-fA-F0-9]{8}\.[a-zA-Z0-9]+\z"))
                throw new InvalidDataException("本地附件名称无效。");
            return Path.Combine(directory, name);
        }

        public static string SealedPath(string directory, string name)
        {
            PlainPath(directory, name);
            using (SHA256 hash = SHA256.Create())
            {
                byte[] id = hash.ComputeHash(Encoding.UTF8.GetBytes(name.ToLowerInvariant()));
                return Path.Combine(directory, BitConverter.ToString(id).Replace("-", "").ToLowerInvariant() + ".memoenc");
            }
        }

        public void Write(string directory, string name, Stream source, bool protect)
        {
            string destination = protect ? SealedPath(directory, name) : PlainPath(directory, name);
            string temp = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (FileStream output = new FileStream(temp, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
                {
                    if (protect)
                    {
                        using (Aes aes = Aes.Create())
                        using (HMACSHA256 mac = new HMACSHA256(Derive("mac/" + name.ToLowerInvariant())))
                        {
                            aes.Key = Derive("encryption");
                            aes.GenerateIV();
                            output.Write(new byte[32], 0, 32);
                            output.Write(aes.IV, 0, aes.IV.Length);
                            using (CryptoStream cipher = new CryptoStream(output, aes.CreateEncryptor(), CryptoStreamMode.Write, true))
                            {
                                source.CopyTo(cipher);
                                cipher.FlushFinalBlock();
                            }
                            output.Position = 32;
                            byte[] tag = mac.ComputeHash(output);
                            output.Position = 0;
                            output.Write(tag, 0, tag.Length);
                        }
                    }
                    else source.CopyTo(output);
                    output.Flush(true);
                }
                if (File.Exists(destination)) File.Replace(temp, destination, null);
                else File.Move(temp, destination);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        // Verify before releasing any clear bytes. The file stays read-only from
        // verification through decryption, including when supplied to WebView2.
        Stream OpenSealed(string directory, string name)
        {
            string path = SealedPath(directory, name);
            FileStream file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            try
            {
                using (HMACSHA256 mac = new HMACSHA256(Derive("mac/" + name.ToLowerInvariant())))
                using (Aes aes = Aes.Create())
                {
                    byte[] tag = new byte[32], iv = new byte[16];
                    if (file.Read(tag, 0, tag.Length) != tag.Length) throw new InvalidDataException("附件已损坏。");
                    byte[] expected = mac.ComputeHash(file);
                    int difference = 0;
                    for (int i = 0; i < tag.Length; i++) difference |= tag[i] ^ expected[i];
                    if (difference != 0) throw new CryptographicException("附件校验失败。");
                    file.Position = tag.Length;
                    if (file.Read(iv, 0, iv.Length) != iv.Length) throw new InvalidDataException("附件已损坏。");
                    aes.Key = Derive("encryption");
                    return new CryptoStream(file, aes.CreateDecryptor(aes.Key, iv), CryptoStreamMode.Read);
                }
            }
            catch { file.Dispose(); throw; }
        }

        public void Prepare(string directory, string name)
        {
            string plain = PlainPath(directory, name);
            Stream input;
            try { input = File.OpenRead(plain); }
            catch (FileNotFoundException) { return; } // Already sealed or a pre-existing broken link.
            using (input) Write(directory, name, input, true);
        }

        public void FinishPrivate(string directory, string name)
        {
            string plain = PlainPath(directory, name);
            FileStream source;
            try { source = File.Open(plain, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete); }
            catch (FileNotFoundException) { return; }
            using (source)
            using (SHA256 hash = SHA256.Create())
            using (Stream encryptedCopy = OpenSealed(directory, name))
            {
                if (!Convert.ToBase64String(hash.ComputeHash(source)).Equals(Convert.ToBase64String(hash.ComputeHash(encryptedCopy))))
                    throw new IOException("附件在加密期间发生变化，请重试。");
                File.Delete(plain);
            }
        }

        public void FinishPublic(string directory, string name)
        {
            if (File.Exists(PlainPath(directory, name)) || !File.Exists(SealedPath(directory, name))) return;
            using (Stream input = OpenSealed(directory, name)) Write(directory, name, input, false);
        }

        public Stream Read(string directory, string name)
        {
            string plain = PlainPath(directory, name);
            if (File.Exists(plain)) return File.Open(plain, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            return OpenSealed(directory, name);
        }
    }
}
