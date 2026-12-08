//> using scala 2.13.16
//> using dep io.7mind.izumi::fundamentals-platform:1.2.25

// Copied from github.com/7mind/gore, internal/conformance/clicorpus/cli.scala at commit 742f5dd (MIT, copyright Septimal Mind); only this line was added.
// Drives the released upstream command-line parser and help formatter over the questions of
// internal/conformance/clicorpus, so that package cli can be compared with them.
//
// Usage: scala-cli run cli.scala -- <input file> <output file>
//
// Input, one question per line:
//   P <args>   parse a command line; <args> is "-" for none, else the arguments in hex, joined
//              by commas, with "." for the empty argument
//   D <name>   render the help of the schema of that name (the schemas are below)
//
// Output, one answer per line, in the same order: "P OK <canonical form>", "P ERR <duplicated
// roles>" or "D <name> <text in hex>". clicorpus.go produces the same canonical form in Go.

import izumi.fundamentals.platform.cli._
import izumi.fundamentals.platform.cli.model._
import izumi.fundamentals.platform.cli.model.schema._

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, Paths}
import scala.jdk.CollectionConverters._

object CliOracle {
  def hex(s: String): String = if (s.isEmpty) "." else s.getBytes(UTF_8).map(b => f"${b & 0xff}%02x").mkString
  def unhex(s: String): String = if (s == ".") "" else new String(s.grouped(2).map(Integer.parseInt(_, 16).toByte).toArray, UTF_8)
  def list(xs: Seq[String]): String = if (xs.isEmpty) "-" else xs.mkString(",")

  def ep(a: EntrypointArgs): String = {
    val raw = list(a.raw.map(hex))
    val flags = list(a.flags.map(f => hex(f.name)))
    val values = list(a.values.map(v => hex(v.name) + ":" + hex(v.value)))
    val free = list(a.freeArgs.map(hex))
    s"r=$raw;f=$flags;v=$values;a=$free"
  }

  object LauncherOptions extends ParserDef {
    val logLevelRootParam = arg("log-level-root", "ll", "root log level", "{trace|debug|info|warn|error|critical}")
    val logFormatParam = arg("log-format", "lf", "log format", "{text|json}")
    val dumpContext = flag("debug-dump-graph", "dump DI graph for debugging")
    val use = arg("use", "u", "activate a choice on functionality axis", "<axis>:<choice>")
  }

  object ConvertOptions extends ParserDef {
    val quality = arg("quality", "q", "output quality", "<0..100>")
    val force = flag("force", "f", "overwrite the output")
    val format = arg("format", "output format", "{jpg|png}")
    val quiet = flag("quiet", "print nothing")
  }

  object MultilineOptions extends ParserDef {
    val alpha = arg("alpha", "a", "first line\nsecond line", "<v>")
    val beta = flag("beta", "")
  }

  val baseDoc: String =
    "izumi/distage role application launcher\n\nGeneral commandline format:\n\n  * launcher [launcher options] [:role-name [role options] -- <role-args>]"
  val notes: String =
    "Notes:\n\n  * Example:\n\n    launcher :help :my-role -- my-role-arg :role2\n\nAvailable functionality choices:\n  - repo:\n    - prod\n    - dummy"

  def docs(name: String): String = ParserSchemaFormatter.makeDocs(name match {
    case "launcher" =>
      ParserSchema(
        GlobalArgsSchema(LauncherOptions, Some(baseDoc), Some(notes)),
        Seq(
          RoleParserSchema("convert", ConvertOptions, Some("convert images"), Some("Notes:\n\n  * the input is not modified"), freeArgsAllowed = true),
          RoleParserSchema("help", ParserDef.Empty, Some("show commandline help"), None, freeArgsAllowed = false),
          RoleParserSchema("bare", ParserDef.Empty, None, None, freeArgsAllowed = false),
          RoleParserSchema("args-only", ParserDef.Empty, None, None, freeArgsAllowed = true),
        ),
      )
    case "empty" =>
      ParserSchema(GlobalArgsSchema(ParserDef.Empty, None, None), Seq.empty)
    case "global-doc" =>
      ParserSchema(GlobalArgsSchema(ParserDef.Empty, Some("just a doc"), None), Seq.empty)
    case "roles-only" =>
      ParserSchema(
        GlobalArgsSchema(ParserDef.Empty, None, None),
        Seq(
          RoleParserSchema("a", ConvertOptions, None, None, freeArgsAllowed = false),
          RoleParserSchema("b", ParserDef.Empty, Some("b doc"), Some("b notes"), freeArgsAllowed = true),
        ),
      )
    case "whitespace" =>
      ParserSchema(
        GlobalArgsSchema(MultilineOptions, Some("\n\n  doc with\n\n  blank lines \n\n"), Some("\tnotes\twith tabs\t\n")),
        Seq(RoleParserSchema("w", MultilineOptions, Some("  d  "), Some("n\n\nn2"), freeArgsAllowed = true)),
      )
    case "options-no-doc" =>
      ParserSchema(
        GlobalArgsSchema(ConvertOptions, None, Some("notes only")),
        Seq(RoleParserSchema("z", ParserDef.Empty, None, Some("only notes"), freeArgsAllowed = false)),
      )
  })

  def main(args: Array[String]): Unit = {
    // before the formatter is initialised: it reads the setting once
    System.setProperty("izumi.platform.disable-terminal-colors", "true")
    val parser = new CLIParserImpl(new MultiModalArgsParserImpl(), new SubArgsParserImpl())
    val out = new java.lang.StringBuilder
    Files.readAllLines(Paths.get(args(0)), UTF_8).asScala.foreach {
      line =>
        line.split(" ", 2) match {
          case Array("P", enc) =>
            val argv = if (enc == "-") Array.empty[String] else enc.split(",").map(unhex)
            parser.parse(argv) match {
              case Right(r) =>
                out.append("P OK ").append(ep(r.globalParameters))
                r.roles.foreach(x => out.append(" | ").append(hex(x.role)).append(' ').append(ep(x.roleParameters)))
                out.append('\n')
              case Left(CLIParser.ParserError.DuplicatedRoles(bad)) =>
                out.append("P ERR ").append(list(bad.toSeq.sorted.map(hex))).append('\n')
            }
          case Array("D", name) =>
            val text = docs(name)
            require(!text.contains('\u001b'), s"the help of $name has colors")
            out.append("D ").append(name).append(' ').append(hex(text)).append('\n')
          case other =>
            throw new IllegalArgumentException(s"bad line: ${other.mkString(" ")}")
        }
    }
    Files.write(Paths.get(args(1)), out.toString.getBytes(UTF_8))
    ()
  }
}
