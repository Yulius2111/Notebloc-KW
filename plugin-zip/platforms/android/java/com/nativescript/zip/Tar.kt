package com.nativescript.zip

import android.content.Context
import android.net.Uri
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream

/**
 * Minimal streaming TAR extractor (ustar + GNU long names + pax path headers).
 * Used to read `.nb-bak` backups, which are plain uncompressed tar archives.
 * Streams entry by entry so big backups never sit in memory.
 */
class Tar {
    interface TarCallback {
        fun onComplete(extractedFolder: String, fileCount: Int)
        fun onError(e: Exception)
        fun onProgress(entryName: String, totalBytesProcessed: Long)
    }

    companion object {
        private const val BLOCK = 512

        @JvmStatic
        fun untar(context: Context, archive: String, directory: String, callback: TarCallback) {
            Thread {
                try {
                    val count = untarSync(context, archive, directory, callback)
                    callback.onComplete(directory, count)
                } catch (e: Exception) {
                    callback.onError(e)
                }
            }.start()
        }

        private fun open(context: Context, archive: String): InputStream {
            return if (archive.startsWith("content://")) {
                context.contentResolver.openInputStream(Uri.parse(archive))
                    ?: throw IOException("Cannot open $archive")
            } else {
                File(archive).inputStream()
            }
        }

        private fun readFully(input: InputStream, buf: ByteArray, len: Int): Int {
            var read = 0
            while (read < len) {
                val n = input.read(buf, read, len - read)
                if (n < 0) break
                read += n
            }
            return read
        }

        private fun skipFully(input: InputStream, count: Long) {
            var left = count
            val tmp = ByteArray(8192)
            while (left > 0) {
                val n = input.read(tmp, 0, minOf(left, tmp.size.toLong()).toInt())
                if (n < 0) throw IOException("Unexpected end of tar archive")
                left -= n
            }
        }

        private fun cString(buf: ByteArray, offset: Int, len: Int): String {
            var end = offset
            while (end < offset + len && buf[end].toInt() != 0) end++
            return String(buf, offset, end - offset, Charsets.UTF_8)
        }

        private fun octal(buf: ByteArray, offset: Int, len: Int): Long {
            // GNU base-256 encoding for very large sizes
            if (buf[offset].toInt() and 0x80 != 0) {
                var v = (buf[offset].toInt() and 0x7f).toLong()
                for (i in 1 until len) v = (v shl 8) or (buf[offset + i].toLong() and 0xff)
                return v
            }
            val s = cString(buf, offset, len).trim()
            return if (s.isEmpty()) 0L else s.toLong(8)
        }

        private fun readEntryText(input: InputStream, size: Long): String {
            val data = ByteArray(size.toInt())
            if (readFully(input, data, data.size) < data.size) throw IOException("Truncated tar header data")
            val pad = (BLOCK - (size % BLOCK)) % BLOCK
            skipFully(input, pad)
            return String(data, Charsets.UTF_8).trimEnd('\u0000', '\n')
        }

        private fun untarSync(context: Context, archive: String, directory: String, callback: TarCallback): Int {
            val root = File(directory)
            root.mkdirs()
            val rootCanonical = root.canonicalPath
            var files = 0
            var total = 0L
            var longName: String? = null
            var paxPath: String? = null
            val header = ByteArray(BLOCK)
            val copyBuf = ByteArray(64 * 1024)

            BufferedInputStream(open(context, archive), 256 * 1024).use { input ->
                while (true) {
                    val got = readFully(input, header, BLOCK)
                    if (got < BLOCK) break
                    if (header.all { it.toInt() == 0 }) break // end-of-archive block

                    var name = cString(header, 0, 100)
                    val size = octal(header, 124, 12)
                    val type = header[156].toInt().toChar()
                    val prefix = cString(header, 345, 155)
                    if (prefix.isNotEmpty() && cString(header, 257, 5) == "ustar") name = "$prefix/$name"

                    when (type) {
                        'L' -> { longName = readEntryText(input, size); continue }
                        'x' -> {
                            // pax extended header: "<len> path=<value>\n" records
                            val text = readEntryText(input, size)
                            text.lines().forEach { line ->
                                // record format: "<len> <key>=<value>"
                                val record = line.substringAfter(' ', "")
                                if (record.startsWith("path=")) paxPath = record.removePrefix("path=")
                            }
                            continue
                        }
                        'g' -> { skipFully(input, size + (BLOCK - (size % BLOCK)) % BLOCK); continue }
                    }
                    longName?.let { name = it; longName = null }
                    paxPath?.let { name = it; paxPath = null }

                    val target = File(root, name)
                    // zip-slip guard: never write outside the target directory
                    if (!target.canonicalPath.startsWith(rootCanonical + File.separator) && target.canonicalPath != rootCanonical) {
                        throw IOException("Blocked unsafe tar entry: $name")
                    }

                    val isDir = type == '5' || name.endsWith("/")
                    val isFile = type == '0' || type == '\u0000'
                    if (isDir) {
                        target.mkdirs()
                    } else if (isFile) {
                        target.parentFile?.mkdirs()
                        FileOutputStream(target).use { out ->
                            var left = size
                            while (left > 0) {
                                val n = input.read(copyBuf, 0, minOf(left, copyBuf.size.toLong()).toInt())
                                if (n < 0) throw IOException("Unexpected end of tar archive in $name")
                                out.write(copyBuf, 0, n)
                                left -= n
                                total += n
                            }
                        }
                        files++
                        callback.onProgress(name, total)
                        skipFully(input, (BLOCK - (size % BLOCK)) % BLOCK)
                        continue
                    } else {
                        // symlinks, devices, etc: ignored, but their data blocks must be skipped
                        skipFully(input, size + (BLOCK - (size % BLOCK)) % BLOCK)
                        continue
                    }
                }
            }
            return files
        }
    }
}
