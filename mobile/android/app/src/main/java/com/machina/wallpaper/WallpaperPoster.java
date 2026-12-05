package com.machina.wallpaper;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES20;
import android.opengl.GLUtils;
import android.os.Build;
import android.view.Surface;
import android.view.SurfaceHolder;
import androidx.annotation.Nullable;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The world's preview picture (the gallery's), for the moments the live wallpaper's page cannot
 * show the world: while it starts, after its process ended, or when no web view can run on the
 * phone. It is the picture the page itself shows while the world builds (wallpaper.js), so the
 * home screen is never black: a black wallpaper reads as one that did not apply.
 */
final class WallpaperPoster {

    private static final String SCENES = "public/src/renderer/scenes/";
    private static final String FALLBACK_SCENE = "machina";
    // The names web/mobile/store.js accepts for worlds and colors.
    private static final Pattern NAME = Pattern.compile("^[a-z0-9][a-z0-9._-]{0,63}$", Pattern.CASE_INSENSITIVE);

    private WallpaperPoster() {}

    /** The world and its colors in the app's saved settings: { scene, palette or "" }. */
    static String[] choose(@Nullable String settingsJson) {
        String scene = FALLBACK_SCENE;
        String palette = "";
        if (settingsJson != null && !settingsJson.isEmpty()) {
            try {
                JSONObject settings = new JSONObject(settingsJson);
                String s = settings.optString("scene", "");
                if (NAME.matcher(s).matches()) {
                    scene = s;
                }
                JSONObject palettes = settings.optJSONObject("palettes");
                String p = palettes == null ? "" : palettes.optString(scene, "");
                if (NAME.matcher(p).matches()) {
                    palette = p;
                }
            } catch (JSONException ignored) {
                // unreadable: Machina's own picture
            }
        }
        return new String[] { scene, palette };
    }

    /**
     * The picture of that world in those colors, else the world's own, else Machina's, else the
     * wallpaper picker's thumbnail. Null only when nothing could be read.
     */
    @Nullable
    static Bitmap load(Context context, String scene, String palette) {
        List<String> paths = new ArrayList<>();
        add(paths, context, scene, palette);
        if (!FALLBACK_SCENE.equals(scene)) {
            add(paths, context, FALLBACK_SCENE, "");
        }
        for (String path : paths) {
            try (InputStream in = context.getAssets().open(path)) {
                Bitmap picture = BitmapFactory.decodeStream(in);
                if (picture != null) {
                    return picture;
                }
            } catch (IOException | RuntimeException | OutOfMemoryError ignored) {
                // not there (an imported world has no picture in the APK): the next one
            }
        }
        try {
            return BitmapFactory.decodeResource(context.getResources(), R.drawable.wallpaper_thumb);
        } catch (RuntimeException | OutOfMemoryError e) {
            return null;
        }
    }

    private static void add(List<String> paths, Context context, String scene, String palette) {
        // No colors picked yet: the world's default colors, as in the app.
        String p = palette.isEmpty() ? defaultPalette(context, scene) : palette;
        if (!p.isEmpty()) {
            // The portrait frame of this world and colors (scripts/make-posters.js), then the
            // gallery's landscape preview.
            paths.add("public/posters/" + scene + "-" + p + ".jpg");
            paths.add(SCENES + scene + "/thumb-" + p + ".jpg");
        }
        paths.add(SCENES + scene + "/thumb.jpg");
    }

    private static String defaultPalette(Context context, String scene) {
        try (InputStream in = context.getAssets().open(SCENES + scene + "/scene.json")) {
            JSONObject meta = new JSONObject(read(in));
            String id = meta.optString("defaultPalette", "");
            if (id.isEmpty()) {
                JSONArray palettes = meta.optJSONArray("palettes");
                JSONObject first = palettes == null ? null : palettes.optJSONObject(0);
                id = first == null ? "" : first.optString("id", "");
            }
            return NAME.matcher(id).matches() ? id : "";
        } catch (IOException | JSONException e) {
            return "";
        }
    }

    private static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int n;
        while ((n = in.read(chunk)) > 0) {
            out.write(chunk, 0, n);
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    // ------------------------------------------------------------ straight onto the surface

    /**
     * Draws the picture, centered and cropped to fill, with OpenGL ES, and lets go of the surface
     * again: a virtual display can take it afterwards (a canvas would keep it). False when the
     * surface could not be taken, for instance while a virtual display still lets go of it.
     */
    static boolean paintGl(Surface surface, @Nullable Bitmap picture, int width, int height) {
        if (surface == null || !surface.isValid() || width <= 0 || height <= 0) {
            return false;
        }
        EGLDisplay display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
        if (display == null || display == EGL14.EGL_NO_DISPLAY) {
            return false;
        }
        int[] version = new int[2];
        if (!EGL14.eglInitialize(display, version, 0, version, 1)) {
            return false;
        }
        int[] wanted = {
            EGL14.EGL_RED_SIZE, 8,
            EGL14.EGL_GREEN_SIZE, 8,
            EGL14.EGL_BLUE_SIZE, 8,
            EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
            EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT,
            EGL14.EGL_NONE,
        };
        EGLConfig[] configs = new EGLConfig[1];
        int[] found = new int[1];
        if (!EGL14.eglChooseConfig(display, wanted, 0, configs, 0, 1, found, 0) || found[0] < 1) {
            return false;
        }
        EGLContext context = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT, new int[] { EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE }, 0);
        if (context == null || context == EGL14.EGL_NO_CONTEXT) {
            return false;
        }
        EGLSurface target = EGL14.EGL_NO_SURFACE;
        try {
            target = EGL14.eglCreateWindowSurface(display, configs[0], surface, new int[] { EGL14.EGL_NONE }, 0);
            if (target == null || target == EGL14.EGL_NO_SURFACE || !EGL14.eglMakeCurrent(display, target, target, context)) {
                return false;
            }
            GLES20.glViewport(0, 0, width, height);
            GLES20.glClearColor(0f, 0f, 0f, 1f);
            GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
            if (picture != null && !picture.isRecycled()) {
                drawCropped(picture, width, height);
            }
            return EGL14.eglSwapBuffers(display, target);
        } catch (RuntimeException e) {
            return false; // the surface went away meanwhile
        } finally {
            EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
            if (target != null && target != EGL14.EGL_NO_SURFACE) {
                EGL14.eglDestroySurface(display, target); // lets go of the surface
            }
            EGL14.eglDestroyContext(display, context);
            EGL14.eglReleaseThread();
        }
    }

    private static final String VERTEX =
        "attribute vec2 a_pos; attribute vec2 a_uv; varying vec2 v_uv;"
        + "void main() { v_uv = a_uv; gl_Position = vec4(a_pos, 0.0, 1.0); }";
    private static final String FRAGMENT =
        "precision mediump float; varying vec2 v_uv; uniform sampler2D u_picture;"
        + "void main() { gl_FragColor = texture2D(u_picture, v_uv); }";

    private static void drawCropped(Bitmap picture, int width, int height) {
        int program = program();
        if (program == 0) {
            return;
        }
        int[] texture = new int[1];
        GLES20.glGenTextures(1, texture, 0);
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture[0]);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
        GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, picture, 0);
        // The part of the picture that fills the screen; the picture's top row is v = 0.
        float[] uv = crop(picture.getWidth(), picture.getHeight(), width, height);
        float[] quad = {
            -1f, -1f, uv[0], uv[3],
            1f, -1f, uv[2], uv[3],
            -1f, 1f, uv[0], uv[1],
            1f, 1f, uv[2], uv[1],
        };
        FloatBuffer vertices = ByteBuffer.allocateDirect(quad.length * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
        vertices.put(quad);
        GLES20.glUseProgram(program);
        int pos = GLES20.glGetAttribLocation(program, "a_pos");
        int tex = GLES20.glGetAttribLocation(program, "a_uv");
        vertices.position(0);
        GLES20.glVertexAttribPointer(pos, 2, GLES20.GL_FLOAT, false, 16, vertices);
        GLES20.glEnableVertexAttribArray(pos);
        vertices.position(2);
        GLES20.glVertexAttribPointer(tex, 2, GLES20.GL_FLOAT, false, 16, vertices);
        GLES20.glEnableVertexAttribArray(tex);
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
        GLES20.glUniform1i(GLES20.glGetUniformLocation(program, "u_picture"), 0);
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
        GLES20.glDeleteTextures(1, texture, 0);
        GLES20.glDeleteProgram(program);
    }

    private static int program() {
        int vertex = shader(GLES20.GL_VERTEX_SHADER, VERTEX);
        int fragment = shader(GLES20.GL_FRAGMENT_SHADER, FRAGMENT);
        if (vertex == 0 || fragment == 0) {
            return 0;
        }
        int program = GLES20.glCreateProgram();
        GLES20.glAttachShader(program, vertex);
        GLES20.glAttachShader(program, fragment);
        GLES20.glLinkProgram(program);
        GLES20.glDeleteShader(vertex);
        GLES20.glDeleteShader(fragment);
        int[] linked = new int[1];
        GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, linked, 0);
        if (linked[0] == 0) {
            GLES20.glDeleteProgram(program);
            return 0;
        }
        return program;
    }

    private static int shader(int type, String source) {
        int shader = GLES20.glCreateShader(type);
        if (shader == 0) {
            return 0;
        }
        GLES20.glShaderSource(shader, source);
        GLES20.glCompileShader(shader);
        int[] compiled = new int[1];
        GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, compiled, 0);
        if (compiled[0] == 0) {
            GLES20.glDeleteShader(shader);
            return 0;
        }
        return shader;
    }

    /**
     * Draws the picture with a canvas: the last resort, for phones where OpenGL can't take the
     * surface. The surface then stays with this process until it is replaced, so no virtual
     * display can draw on it before that.
     */
    static boolean paintCanvas(SurfaceHolder holder, @Nullable Bitmap picture) {
        Canvas canvas = null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                try {
                    canvas = holder.lockHardwareCanvas();
                } catch (RuntimeException e) {
                    canvas = null; // not offered here: the software canvas
                }
            }
            if (canvas == null) {
                canvas = holder.lockCanvas();
            }
            if (canvas == null) {
                return false;
            }
            canvas.drawColor(Color.BLACK);
            if (picture != null && !picture.isRecycled()) {
                int w = canvas.getWidth();
                int h = canvas.getHeight();
                float[] uv = crop(picture.getWidth(), picture.getHeight(), w, h);
                Rect from = new Rect(
                    Math.round(uv[0] * picture.getWidth()),
                    Math.round(uv[1] * picture.getHeight()),
                    Math.round(uv[2] * picture.getWidth()),
                    Math.round(uv[3] * picture.getHeight())
                );
                canvas.drawBitmap(picture, from, new Rect(0, 0, w, h), new Paint(Paint.FILTER_BITMAP_FLAG));
            }
            return true;
        } catch (RuntimeException e) {
            return false; // the surface is going away
        } finally {
            if (canvas != null) {
                try {
                    holder.unlockCanvasAndPost(canvas);
                } catch (RuntimeException ignored) {
                    // the surface went away while drawing
                }
            }
        }
    }

    /** The picture's part that fills a width x height screen: { left, top, right, bottom }, 0..1. */
    private static float[] crop(int pictureWidth, int pictureHeight, int width, int height) {
        float picture = (float) pictureWidth / Math.max(1, pictureHeight);
        float screen = (float) width / Math.max(1, height);
        if (picture > screen) {
            float side = (1f - screen / picture) / 2f;
            return new float[] { side, 0f, 1f - side, 1f };
        }
        float side = (1f - picture / screen) / 2f;
        return new float[] { 0f, side, 1f, 1f - side };
    }
}
