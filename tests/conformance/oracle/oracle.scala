//> using scala 2.13.16
//> using dep io.7mind.izumi::distage-core:1.2.25

// Drives the released upstream distage planner and verifier over synthetic modules given in the
// line protocol of tests/support/conformance.ts, so that this port can be compared with it.
//
// Usage: scala-cli run oracle.scala -- <input file> <output file>
//
// Keys are named strings (sets are named Set[String]); every binding is a function provider whose
// identity is its id, so the answer can say which binding the planner selected. A set element that
// is a reference has no provider: it is printed as "ref:<key>" or "weak:<key>".
//
// The driver comes from github.com/7mind/gore (internal/conformance/oracle/oracle.scala at
// 742f5dd, MIT, copyright Septimal Mind). The lines REF and WEAK were added here.

import distage._
import izumi.distage.model.PlannerInput
import izumi.distage.model.definition.Axis.AxisChoice
import izumi.distage.model.definition.{Axis, Binding, BindingOrigin, BindingTag, ImplDef}
import izumi.distage.model.plan.ExecutableOp
import izumi.distage.model.planning.AxisPoint
import izumi.distage.model.reflection.{LinkedParameter, Provider, SetKeyMeta, SymbolInfo}
import izumi.distage.model.reflection.Provider.ProviderType
import izumi.distage.planning.solver.PlanVerifier
import izumi.fundamentals.collections.nonempty.NESet
import izumi.fundamentals.platform.functional.Identity
import izumi.fundamentals.platform.language.SourceFilePosition

import scala.collection.mutable
import scala.io.Source

object Oracle {
  final class Ax(axisName: String) extends Axis { override def name: String = axisName }

  private val axes = mutable.HashMap.empty[String, Ax]
  private val choices = mutable.HashMap.empty[(String, String), AxisChoice]

  def choice(point: String): AxisChoice = {
    val Array(a, v) = point.split(":", 2)
    choices.getOrElseUpdate(
      (a, v), {
        val ax = axes.getOrElseUpdate(a, new Ax(a))
        new ax.AxisChoiceDef { override def value: String = v }
      },
    )
  }

  def list(s: String): List[String] = if (s == "-") Nil else s.split(",").toList

  final class Model(val id: String) {
    val sets = mutable.HashSet.empty[String]
    val bindings = mutable.ArrayBuffer.empty[Binding]
    var roots: Set[DIKey] = Set.empty
    val origin: BindingOrigin = BindingOrigin(SourceFilePosition.unknown)

    def key(name: String): DIKey.BasicKey =
      if (sets.contains(name)) DIKey.get[Set[String]].named(name) else DIKey.get[String].named(name)

    def provider(underlying: String, params: List[DIKey]): Provider = {
      Provider.ProviderImpl[String](
        parameters = params.map(k => LinkedParameter(SymbolInfo("p", k.tpe, isByName = false, wasGeneric = false), k)),
        ret = SafeType.get[String],
        underlying = underlying,
        fun = (_: Seq[Any]) => underlying,
        providerType = ProviderType.Function,
      )
    }

    def tags(s: String): Set[BindingTag] = list(s).map(p => BindingTag.AxisTag(choice(p)): BindingTag).toSet

    def module: Module = Module.make(bindings.toSet)
  }

  def keyName(k: DIKey): String = k match {
    case DIKey.IdKey(_, id, _) => id.toString
    case DIKey.SetElementKey(set, _, _) => keyName(set) + "/el"
    case other => other.toString
  }

  def underlyingOf(op: ExecutableOp): Option[String] = op match {
    case c: ExecutableOp.WiringOp.CallProvider => Some(c.wiring.provider.underlying.toString)
    case _ => None
  }

  def plan(m: Model, aid: String, act: String): String = {
    val activation = Activation(list(act).map(choice).map(c => (c.axis: Axis) -> c).toMap)
    val head = s"PLAN ${m.id} $aid"
    try {
      Injector[Identity]().plan(PlannerInput(m.module, m.roots, activation)) match {
        case Left(errs) =>
          s"$head ERR ${errs.toList.map(_.getClass.getSimpleName).distinct.sorted.mkString(",")}"
        case Right(p) =>
          val ops = p.stepsUnordered.toList
          // every provider op, grouped by the name of the key it contributes to
          val calls = ops.collect {
            case c: ExecutableOp.WiringOp.CallProvider if !c.target.isInstanceOf[DIKey.SetElementKey] =>
              keyName(c.target) -> c.wiring.provider.underlying.toString
          }.groupBy(_._1).toList.sortBy(_._1).map { case (k, vs) => s"$k=${vs.map(_._2).sorted.mkString("+")}" }
          val setOps = ops.collect {
            case s: ExecutableOp.CreateSet =>
              val members = s.members.toList.map {
                case DIKey.SetElementKey(_, _, SetKeyMeta.WithImpl(d: ImplDef.ProviderImpl)) => d.function.underlying.toString
                case DIKey.SetElementKey(_, _, SetKeyMeta.WithImpl(r: ImplDef.ReferenceImpl)) => (if (r.weak) "weak:" else "ref:") + keyName(r.key)
                case other => "?" + other
              }.sorted
              s"${keyName(s.target)}=[${members.mkString("+")}]"
          }.sorted
          val imports = ops.collect { case i: ExecutableOp.ImportDependency => keyName(i.target) }.sorted
          s"$head OK calls=${calls.mkString(";")} sets=${setOps.mkString(";")} imports=${imports.mkString(",")}"
      }
    } catch {
      case t: Throwable => s"$head THROW ${t.getClass.getSimpleName}"
    }
  }

  def verify(m: Model, vid: String, excluded: String): String = {
    val head = s"VER ${m.id} $vid"
    val ex: Set[NESet[AxisPoint]] = list(excluded).map {
      conj => NESet.unsafeFrom(conj.split('+').toSet.map((p: String) => choice(p).toAxisPoint))
    }.toSet
    try {
      val res = PlanVerifier().verify[Identity](m.module, Roots(m.roots), _ => false, ex)
      res.issues match {
        case None => s"$head OK"
        case Some(issues) =>
          s"$head FAIL ${issues.toSet.toList.map((i: izumi.distage.model.planning.PlanIssue) => i.getClass.getSimpleName + "@" + keyName(i.key)).sorted.mkString(";")}"
      }
    } catch {
      case t: Throwable => s"$head THROW ${t.getClass.getSimpleName}"
    }
  }

  def main(args: Array[String]): Unit = {
    val out = new java.io.PrintWriter(new java.io.BufferedWriter(new java.io.FileWriter(args(1))))
    var m: Model = null
    for (line <- Source.fromFile(args(0)).getLines() if line.nonEmpty) {
      line.split(" ").toList match {
        case "MODEL" :: id :: Nil => m = new Model(id)
        case "SET" :: k :: Nil =>
          m.sets += k
          m.bindings += Binding.EmptySetBinding(m.key(k), Set.empty, m.origin)
        case "BIND" :: bid :: k :: tags :: deps :: Nil =>
          val p = m.provider(bid, list(deps).map(m.key))
          m.bindings += Binding.SingletonBinding(m.key(k), ImplDef.ProviderImpl(p.ret, p), m.tags(tags), m.origin)
        case "MUT" :: bid :: k :: tags :: deps :: Nil =>
          val p = m.provider(bid, m.key(k) :: list(deps).map(m.key))
          m.bindings += Binding.SingletonBinding(m.key(k), ImplDef.ProviderImpl(p.ret, p), m.tags(tags), m.origin, isMutator = true)
        case "SETEL" :: _ :: implid :: setk :: tags :: deps :: Nil =>
          val p = m.provider(implid, list(deps).map(m.key))
          val impl = ImplDef.ProviderImpl(p.ret, p)
          val elKey = DIKey.SetElementKey(m.key(setk), DIKey.TypeKey(impl.implType), SetKeyMeta.WithImpl(impl))
          m.bindings += Binding.SetElementBinding(elKey, impl, m.tags(tags), m.origin)
        case ("REF" | "WEAK") :: _ :: target :: setk :: tags :: Nil =>
          // what `many[T].ref[I]` and `many[T].weak[I]` of the DSL build
          val impl = ImplDef.ReferenceImpl(SafeType.get[String], m.key(target), weak = line.startsWith("WEAK"))
          val elKey = DIKey.SetElementKey(m.key(setk), DIKey.TypeKey(impl.implType), SetKeyMeta.WithImpl(impl))
          m.bindings += Binding.SetElementBinding(elKey, impl, m.tags(tags), m.origin)
        case "ROOTS" :: ks :: Nil => m.roots = list(ks).map(m.key).toSet
        case "ACT" :: aid :: act :: Nil => out.println(plan(m, aid, act))
        case "VERIFY" :: vid :: ex :: Nil => out.println(verify(m, vid, ex))
        case "END" :: Nil => m = null
        case other => sys.error(s"bad line: $other")
      }
    }
    out.close()
  }
}
